import pg from 'pg';
import { config } from './config.js';

// count(*) and bigserial ids arrive as strings by default; ours are safely below 2^53.
pg.types.setTypeParser(20, Number);

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export async function query<T extends pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(text, params)).rows;
}

export async function one<T extends pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T | undefined> {
  return (await query<T>(text, params))[0];
}

export async function transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  slug text UNIQUE NOT NULL,
  repo_url text NOT NULL,
  branch text,
  root_dir text NOT NULL DEFAULT '',
  health_path text NOT NULL DEFAULT '/',
  auto_rollback boolean NOT NULL DEFAULT true,
  env_encrypted text,
  webhook_secret text NOT NULL,
  active_deployment_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued',
  trigger text NOT NULL,
  source_url text NOT NULL,
  commit_sha text,
  commit_message text,
  framework text,
  port int,
  image text,
  error text,
  build_ms int,
  total_ms int,
  created_at timestamptz NOT NULL DEFAULT now(),
  live_at timestamptz
);
CREATE INDEX IF NOT EXISTS deployments_project ON deployments (project_id, created_at DESC);
CREATE TABLE IF NOT EXISTS logs (
  id bigserial PRIMARY KEY,
  deployment_id uuid NOT NULL REFERENCES deployments ON DELETE CASCADE,
  stream text NOT NULL,
  line text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS logs_deployment ON logs (deployment_id, id);
CREATE TABLE IF NOT EXISTS events (
  id bigserial PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  deployment_id uuid REFERENCES deployments ON DELETE CASCADE,
  kind text NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_project ON events (project_id, id DESC);
CREATE TABLE IF NOT EXISTS traffic (
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  minute timestamptz NOT NULL,
  requests int NOT NULL DEFAULT 0,
  errors int NOT NULL DEFAULT 0,
  latency_ms_total double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, minute)
);`;

export async function migrate(): Promise<void> {
  await transaction(async (client) => {
    // Several services may start together; the lock makes sure only one creates tables at a time.
    await client.query('SELECT pg_advisory_xact_lock(727274)');
    await client.query(schema);
  });
}
