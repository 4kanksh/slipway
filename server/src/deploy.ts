import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectChanged } from './bus.js';
import { config } from './config.js';
import { query } from './db.js';
import { detect } from './detect.js';
import { containerLogs, imageName, removeContainer, removeImage, restartCount, run, startContainer } from './docker.js';
import { probe, waitUntilHealthy } from './health.js';
import { DeploymentLog } from './logs.js';
import { addEvent, cleanUp, getDeployment, getProject, projectEnv, promote, revive } from './releases.js';
import { fetchSource, fileReader, projectFolder, replaceFile } from './source.js';
import type { Deployment } from './types.js';

async function update(deployment: Deployment, fields: Partial<Deployment>): Promise<void> {
  const names = Object.keys(fields);
  await query(`UPDATE deployments SET ${names.map((name, i) => `${name} = $${i + 2}`).join(', ')} WHERE id = $1`, [deployment.id, ...Object.values(fields)]);
  Object.assign(deployment, fields);
  await projectChanged(deployment.project_id);
}

/** The full pipeline: download, detect, build, start, health check, switch traffic. */
export async function deploy(deploymentId: string): Promise<void> {
  const deployment = await getDeployment(deploymentId);
  const project = deployment && (await getProject(deployment.project_id));
  if (!deployment || !project) return;

  const log = new DeploymentLog(deployment.id);
  const started = Date.now();
  const work = await mkdtemp(join(tmpdir(), 'slipway-'));
  const repo = join(work, 'repo');
  const image = imageName(project.id, deployment.id);
  let imageBuilt = false;

  try {
    await update(deployment, { status: 'building' });
    log.write('system', `Fetching ${deployment.source_url}`);
    const source = await fetchSource(deployment.source_url, project.branch, repo, (text) => log.write('build', text));
    const folder = await projectFolder(repo, project.root_dir);
    const plan = await detect(fileReader(repo, folder), project.id);
    const env = projectEnv(project);
    log.write('system', `Detected ${plan.framework} at commit ${source.sha.slice(0, 7)}`);
    await update(deployment, { commit_sha: source.sha, commit_message: source.message, framework: plan.framework, port: plan.port });

    const buildArgs = ['build', '--progress', 'plain', '--tag', image];
    if (plan.dockerfile !== null) {
      const dockerfile = join(work, 'Dockerfile');
      await replaceFile(dockerfile, plan.dockerfile);
      // Local dependencies and secrets that were committed by mistake stay out of the image.
      await replaceFile(`${dockerfile}.dockerignore`, 'node_modules\n.git\n.env\n.env.local\n');
      buildArgs.push('--file', dockerfile);
      const isPublic = ([name]: [string, string]) => plan.publicEnvPrefixes.some((prefix) => name.startsWith(prefix));
      const publicEnv = Object.entries(env).filter(isPublic);
      if (publicEnv.length) {
        await replaceFile(join(folder, '.env.production.local'), publicEnv.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n'));
      }
    }
    const buildStarted = Date.now();
    log.write('system', 'Building image');
    await run('docker', [...buildArgs, folder], {
      env: { DOCKER_BUILDKIT: '1' }, timeoutMs: config.buildTimeoutMs, onOutput: (text) => log.write('build', text),
    });
    imageBuilt = true;
    const buildMs = Date.now() - buildStarted;
    log.write('system', `Build finished in ${(buildMs / 1000).toFixed(1)}s`);
    await update(deployment, { status: 'checking', image, build_ms: buildMs });

    log.write('system', `Starting container and checking ${project.health_path}`);
    await startContainer(deployment.id, image, plan.port, env);
    const health = await waitUntilHealthy(async () => {
      const result = await probe(deployment.id, plan.port, project.health_path);
      if (!result.ok && (await restartCount(deployment.id)) >= 3) return { ok: false, detail: 'the app keeps crashing', fatal: true };
      return result;
    }, config.healthTimeoutMs);
    if (!health.ok) {
      log.write('error', await containerLogs(deployment.id));
      throw new Error(`Health check on ${project.health_path} failed: ${health.detail}`);
    }

    const promoted = await promote(deployment, { previousStatus: 'standby', onlyIfNewer: true });
    if (!promoted) {
      log.write('system', 'A newer deployment is already live, so this one was skipped');
      await removeContainer(deployment.id);
      await update(deployment, { status: 'retired', total_ms: Date.now() - started });
      return;
    }
    await update(deployment, { total_ms: Date.now() - started });
    await addEvent(project.id, deployment.id, 'deployed', `${source.sha.slice(0, 7)} is live (${plan.framework})`);
    log.write('system', `Live in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    await cleanUp(project.id);
  } catch (error) {
    const message = (error as Error).message;
    log.write('error', message);
    await removeContainer(deployment.id).catch(() => undefined);
    if (imageBuilt) await removeImage(image);
    await update(deployment, { status: 'failed', error: message.slice(0, 1000), image: null, total_ms: Date.now() - started });
    const current = await getProject(project.id);
    const kept = current?.active_deployment_id ? 'The live version was not affected.' : '';
    await addEvent(project.id, deployment.id, 'failed', `Deployment failed before going live. ${kept}`.trim());
  } finally {
    await log.flush();
    await rm(work, { recursive: true, force: true });
    await projectChanged(project.id);
  }
}

/** Manual rollback, chosen by the user in the dashboard. */
export async function rollback(deploymentId: string): Promise<void> {
  const deployment = await getDeployment(deploymentId);
  const project = deployment && (await getProject(deployment.project_id));
  if (!deployment || !project || project.active_deployment_id === deployment.id) return;
  const name = deployment.commit_sha?.slice(0, 7) ?? deployment.id.slice(0, 7);
  const started = Date.now();
  try {
    const health = await revive(project, deployment);
    if (!health.ok) throw new Error(health.detail);
    if (!(await promote(deployment, { previousStatus: 'standby', expectedActive: project.active_deployment_id }))) {
      throw new Error('another release happened at the same time');
    }
    await addEvent(project.id, deployment.id, 'rollback', `Rolled back to ${name} in ${Date.now() - started} ms`);
    await cleanUp(project.id);
  } catch (error) {
    await addEvent(project.id, deployment.id, 'failed', `Rollback to ${name} failed: ${(error as Error).message}`);
  } finally {
    await projectChanged(project.id);
  }
}
