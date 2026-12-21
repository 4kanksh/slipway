import { setTimeout as sleep } from 'node:timers/promises';
import { projectChanged } from './bus.js';
import { config } from './config.js';
import { query } from './db.js';
import { containerLogs } from './docker.js';
import { probe } from './health.js';
import { DeploymentLog } from './logs.js';
import { addEvent, cleanUp, getDeployment, getProject, promote, retire, revive } from './releases.js';
import type { Deployment } from './types.js';

interface Watched extends Deployment { health_path: string; auto_rollback: boolean }
interface Trouble { count: number; since: number; reported: boolean }

/** Checks every live app on a timer and rolls back when one keeps failing. */
export class Monitor {
  private readonly trouble = new Map<string, Trouble>();
  private stopped = false;

  async start(): Promise<void> {
    while (!this.stopped) {
      try { await this.tick(); } catch (error) { console.error('monitor', error); }
      await sleep(config.monitorIntervalMs);
    }
  }

  stop(): void { this.stopped = true; }

  private async tick(): Promise<void> {
    const live = await query<Watched>(
      'SELECT d.*, p.health_path, p.auto_rollback FROM projects p JOIN deployments d ON d.id = p.active_deployment_id');
    const ids = new Set(live.map((d) => d.id));
    for (const id of this.trouble.keys()) if (!ids.has(id)) this.trouble.delete(id);
    await Promise.all(live.map((deployment) => this.check(deployment)));
  }

  private async check(deployment: Watched): Promise<void> {
    const result = await probe(deployment.id, deployment.port!, deployment.health_path);
    const trouble = this.trouble.get(deployment.id);
    if (result.ok) {
      if (trouble?.reported) {
        await addEvent(deployment.project_id, deployment.id, 'recovered', 'The app is responding again');
        await projectChanged(deployment.project_id);
      }
      this.trouble.delete(deployment.id);
      return;
    }
    const state = trouble ?? { count: 0, since: Date.now(), reported: false };
    this.trouble.set(deployment.id, state);
    // One failed check can be a blip. Several in a row mean the version is broken.
    if (++state.count < config.monitorFailures || state.reported) return;
    state.reported = true;
    await addEvent(deployment.project_id, deployment.id, 'unhealthy', `Health check failed ${state.count} times in a row (${result.detail})`);
    await projectChanged(deployment.project_id);
    if (deployment.auto_rollback) await this.recover(deployment, state.since, result.detail);
  }

  private async recover(bad: Watched, since: number, reason: string): Promise<void> {
    const project = await getProject(bad.project_id);
    if (!project) return;
    // The standby version is tried first because it is already running. Older ones have to be started.
    const candidates = await query<Deployment>(
      `SELECT * FROM deployments WHERE project_id = $1 AND id <> $2 AND status IN ('standby', 'retired') AND image IS NOT NULL AND live_at IS NOT NULL
       ORDER BY (status = 'standby') DESC, live_at DESC LIMIT 3`, [bad.project_id, bad.id]);

    for (const candidate of candidates) {
      const health = await revive(project, candidate).catch((error: Error) => ({ ok: false, detail: error.message }));
      if (!health.ok) continue;
      const log = new DeploymentLog(bad.id);
      log.write('error', `Replaced automatically: ${reason}`);
      log.write('error', await containerLogs(bad.id));
      await log.flush();
      if (!(await promote(candidate, { previousStatus: 'rolled_back', expectedActive: bad.id }))) return;
      const seconds = ((Date.now() - since) / 1000).toFixed(1);
      await query('UPDATE deployments SET error = $2 WHERE id = $1', [bad.id, `Became unhealthy after release (${reason})`]);
      await addEvent(bad.project_id, candidate.id, 'auto_rollback',
        `Restored ${candidate.commit_sha?.slice(0, 7)} automatically, ${seconds}s after the first failed check`);
      const replaced = await getDeployment(bad.id);
      if (replaced) await retire(replaced, 'rolled_back');
      await cleanUp(bad.project_id);
      await projectChanged(bad.project_id);
      return;
    }
    await addEvent(bad.project_id, bad.id, 'unhealthy', 'No earlier healthy version is available to roll back to');
    await projectChanged(bad.project_id);
  }
}
