import type { Deployment } from './api';

export interface BuildTime { id: string; label: string; buildMs: number; otherMs: number; totalMs: number }

/**
 * Splits each deployment that went live into build time and the rest (download, start and health checks).
 * Failed ones are left out because they stop part way, which would make them look fast.
 */
export function buildTimes(deployments: Deployment[], limit = 15): BuildTime[] {
  return deployments
    .filter((d) => d.status !== 'failed' && d.build_ms !== null && d.total_ms !== null)
    .slice(0, limit)
    .reverse()
    .map((d) => ({
      id: d.id,
      label: d.commit_sha?.slice(0, 7) ?? d.id.slice(0, 7),
      buildMs: d.build_ms!,
      otherMs: Math.max(0, d.total_ms! - d.build_ms!),
      totalMs: d.total_ms!,
    }));
}
