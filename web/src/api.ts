export interface Project {
  id: string; name: string; slug: string; url: string; repo_url: string; branch: string | null; root_dir: string;
  health_path: string; auto_rollback: boolean; active_deployment_id: string | null;
  status?: string; framework?: string; commit_message?: string; last_at?: string;
}
export interface Deployment {
  id: string; status: string; trigger: string; source_url: string; commit_sha: string | null; commit_message: string | null;
  framework: string | null; image: string | null; error: string | null; build_ms: number | null; total_ms: number | null; created_at: string;
}
export interface Event { id: number; kind: string; message: string; created_at: string }
export interface Traffic { minute: string; requests: number; errors: number; latency_ms_total: number }
export interface Detail {
  project: Project; deployments: Deployment[]; events: Event[]; traffic: Traffic[];
  stats: { total: number; failed: number; median_ms: number | null };
  env: Record<string, string>; webhook: { path: string; secret: string };
}
export interface LogLine { id: number; stream: string; line: string }

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'The server did not respond. Try again.');
  return data as T;
}

export const seconds = (ms: number | null | undefined) => (ms == null ? '-' : `${(ms / 1000).toFixed(1)}s`);

export function ago(date: string): string {
  const s = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
