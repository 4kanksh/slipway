/**
 * queued -> building -> checking -> live -> standby -> retired
 * failed:      never received traffic (build or health check failed)
 * rolled_back: was live, then became unhealthy and was replaced automatically
 * standby:     the previous live version, still running so a rollback is instant
 * retired:     container removed, image kept
 */
export type DeploymentStatus =
  | 'queued' | 'building' | 'checking' | 'live' | 'standby' | 'retired' | 'failed' | 'rolled_back';

export interface Project {
  id: string; user_id: string; name: string; slug: string; repo_url: string; branch: string | null;
  root_dir: string; health_path: string; auto_rollback: boolean; env_encrypted: string | null;
  webhook_secret: string; active_deployment_id: string | null; created_at: Date;
}

export interface Deployment {
  id: string; project_id: string; status: DeploymentStatus; trigger: string; source_url: string;
  commit_sha: string | null; commit_message: string | null; framework: string | null; port: number | null;
  image: string | null; error: string | null; build_ms: number | null; total_ms: number | null;
  created_at: Date; live_at: Date | null;
}

export type Job =
  | { kind: 'deploy'; deploymentId: string }
  | { kind: 'rollback'; deploymentId: string }
  | { kind: 'destroy'; deployments: { id: string; image: string | null }[] };
