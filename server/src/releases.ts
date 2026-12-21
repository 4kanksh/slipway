import { channels, projectChanged, redis } from './bus.js';
import { config } from './config.js';
import { decrypt } from './crypto.js';
import { one, query, transaction } from './db.js';
import { removeContainer, removeImage, startContainer } from './docker.js';
import { probe, waitUntilHealthy, type Probe } from './health.js';
import type { Deployment, DeploymentStatus, Project } from './types.js';

const IMAGES_KEPT = 5;

export const getProject = (id: string) => one<Project>('SELECT * FROM projects WHERE id = $1', [id]);
export const getDeployment = (id: string) => one<Deployment>('SELECT * FROM deployments WHERE id = $1', [id]);

export function projectEnv(project: Project): Record<string, string> {
  return project.env_encrypted ? JSON.parse(decrypt(project.env_encrypted, config.encryptionKey)) : {};
}

export async function addEvent(projectId: string, deploymentId: string | null, kind: string, message: string): Promise<void> {
  await query('INSERT INTO events (project_id, deployment_id, kind, message) VALUES ($1, $2, $3, $4)', [projectId, deploymentId, kind, message]);
}

export interface PromoteOptions {
  /** What happens to the version being replaced. */
  previousStatus: 'standby' | 'rolled_back';
  /** Only promote if this is still the live version. Stops two processes from overriding each other. */
  expectedActive?: string | null;
  /** Skip if a newer deployment already went live. Off for rollbacks, which go back on purpose. */
  onlyIfNewer?: boolean;
}

/**
 * Moves live traffic to a deployment. The switch is one database transaction, so the project always
 * points at exactly one version. Both containers are running at this moment, so no request is dropped.
 */
export async function promote(deployment: Deployment, options: PromoteOptions): Promise<boolean> {
  const promoted = await transaction(async (client) => {
    const { rows } = await client.query<Project>('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [deployment.project_id]);
    const project = rows[0];
    if (!project) return false;
    if (options.expectedActive !== undefined && project.active_deployment_id !== options.expectedActive) return false;
    if (options.onlyIfNewer && project.active_deployment_id) {
      const newer = await client.query('SELECT 1 FROM deployments WHERE id = $1 AND created_at > $2', [project.active_deployment_id, deployment.created_at]);
      if (newer.rowCount) return false;
    }
    if (project.active_deployment_id && project.active_deployment_id !== deployment.id) {
      await client.query('UPDATE deployments SET status = $2 WHERE id = $1', [project.active_deployment_id, options.previousStatus]);
    }
    await client.query("UPDATE deployments SET status = 'live', live_at = now(), error = NULL WHERE id = $1", [deployment.id]);
    await client.query('UPDATE projects SET active_deployment_id = $2 WHERE id = $1', [project.id, deployment.id]);
    return true;
  });
  if (promoted) {
    await redis.publish(channels.routes, deployment.project_id);
    await projectChanged(deployment.project_id);
  }
  return promoted;
}

/** Keeps one standby container for instant rollback, stops older ones and deletes the oldest images. */
export async function cleanUp(projectId: string): Promise<void> {
  const old = await query<Deployment>(
    "SELECT * FROM deployments WHERE project_id = $1 AND status = 'standby' ORDER BY live_at DESC OFFSET 1", [projectId]);
  for (const deployment of old) await retire(deployment, 'retired');

  const stale = await query<Deployment>(
    "SELECT * FROM deployments WHERE project_id = $1 AND status IN ('retired', 'rolled_back') AND image IS NOT NULL ORDER BY created_at DESC OFFSET $2",
    [projectId, IMAGES_KEPT]);
  for (const deployment of stale) {
    await removeImage(deployment.image!);
    await query('UPDATE deployments SET image = NULL WHERE id = $1', [deployment.id]);
  }
}

export async function retire(deployment: Deployment, status: DeploymentStatus): Promise<void> {
  await removeContainer(deployment.id);
  await query('UPDATE deployments SET status = $2 WHERE id = $1', [deployment.id, status]);
}

/** Makes sure an earlier version is running and healthy, starting its container again if it was stopped. */
export async function revive(project: Project, deployment: Deployment): Promise<Probe> {
  if (!deployment.image || !deployment.port) return { ok: false, detail: 'its image is no longer stored' };
  const check = () => probe(deployment.id, deployment.port!, project.health_path);
  if ((await check()).ok) return { ok: true, detail: 'already running' };
  await startContainer(deployment.id, deployment.image, deployment.port, projectEnv(project));
  return waitUntilHealthy(check, config.healthTimeoutMs);
}
