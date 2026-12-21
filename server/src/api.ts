import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { channels, enqueue, projectChanged, redis, redisConnection } from './bus.js';
import { config } from './config.js';
import { decrypt, encrypt, hashPassword, randomToken, sha256, verifyGithubSignature, verifyPassword } from './crypto.js';
import { migrate, one, query } from './db.js';
import type { LogLine } from './logs.js';
import type { Deployment, Project } from './types.js';
import { createProject, credentials, isAllowedSource, slugify, updateProject } from './validate.js';

class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}
const SESSION_DAYS = 7;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

declare module 'fastify' { interface FastifyRequest { rawBody?: Buffer } }

await migrate();
const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 2_000_000 });
await app.register(cookie);
await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });

// The webhook signature covers the exact bytes GitHub sent, so keep them next to the parsed JSON.
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
  req.rawBody = body as Buffer;
  try { done(null, body.length ? JSON.parse(body.toString()) : {}); } catch { done(new HttpError(400, 'Invalid JSON')); }
});

app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
  if (error instanceof ZodError) return reply.code(400).send({ error: error.issues[0]?.message ?? 'Invalid input' });
  const status = error.statusCode ?? 500;
  if (status >= 500) app.log.error(error);
  return reply.code(status).send({ error: status >= 500 ? 'Something went wrong' : error.message });
});

// Deployed apps live on sibling subdomains, so a browser may treat them as the same site.
// Checking Origin stops a malicious app from acting as a signed-in user.
app.addHook('onRequest', async (req) => {
  if (['GET', 'HEAD'].includes(req.method) || req.url.startsWith('/api/webhooks/')) return;
  if (req.headers.origin !== config.dashboardOrigin) throw new HttpError(403, 'Request came from an unknown site');
});

// Replies are private to one user, so no browser or proxy may store them.
app.addHook('onSend', async (_req, reply) => { reply.header('cache-control', 'no-store'); });

async function requireUser(req: FastifyRequest): Promise<{ id: string; email: string }> {
  const token = req.cookies.session;
  const user = token ? await one<{ id: string; email: string }>(
    'SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()', [sha256(token)]) : undefined;
  if (!user) throw new HttpError(401, 'Please sign in');
  return user;
}

const idOf = (req: FastifyRequest): string => {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) throw new HttpError(404, 'Not found');
  return id;
};

/** Returns 404 for other people's projects, so ids cannot be probed. */
async function ownProject(req: FastifyRequest): Promise<Project> {
  const user = await requireUser(req);
  const project = await one<Project>('SELECT * FROM projects WHERE id = $1 AND user_id = $2', [idOf(req), user.id]);
  if (!project) throw new HttpError(404, 'Project not found');
  return project;
}

async function ownDeployment(req: FastifyRequest): Promise<Deployment> {
  const user = await requireUser(req);
  const deployment = await one<Deployment>(
    'SELECT d.* FROM deployments d JOIN projects p ON p.id = d.project_id WHERE d.id = $1 AND p.user_id = $2', [idOf(req), user.id]);
  if (!deployment) throw new HttpError(404, 'Deployment not found');
  return deployment;
}

async function startSession(userId: string, reply: FastifyReply): Promise<void> {
  const token = randomToken();
  // Only a hash is stored, so a leaked database does not contain usable sessions.
  await query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha256(token), userId]);
  reply.setCookie('session', token, { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/', maxAge: SESSION_DAYS * 86400 });
}

function publicProject<T extends Project>(project: T) {
  const { env_encrypted, webhook_secret, user_id, ...rest } = project;
  return { ...rest, url: `http://${project.slug}.${config.baseDomain}:${config.publicProxyPort}` };
}

async function createDeployment(project: Project, trigger: string): Promise<Deployment> {
  const deployment = await one<Deployment>(
    'INSERT INTO deployments (project_id, trigger, source_url) VALUES ($1, $2, $3) RETURNING *', [project.id, trigger, project.repo_url]);
  await enqueue({ kind: 'deploy', deploymentId: deployment!.id });
  await projectChanged(project.id);
  return deployment!;
}

const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
const dummyHash = await hashPassword(randomToken());

app.get('/api/health', async () => { await query('SELECT 1'); return { ok: true }; });

app.post('/api/auth/signup', strict, async (req, reply) => {
  const { email, password } = credentials.parse(req.body);
  const user = await one<{ id: string; email: string }>(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id, email', [email, await hashPassword(password)]);
  if (!user) throw new HttpError(409, 'An account with this email already exists');
  await startSession(user.id, reply);
  return { email: user.email };
});

app.post('/api/auth/login', strict, async (req, reply) => {
  const { email, password } = credentials.parse(req.body);
  const user = await one<{ id: string; email: string; password_hash: string }>('SELECT * FROM users WHERE email = $1', [email]);
  // Doing the same work for unknown emails avoids revealing who has an account through timing.
  const valid = await verifyPassword(password, user?.password_hash ?? dummyHash);
  if (!user || !valid) throw new HttpError(401, 'Wrong email or password');
  await startSession(user.id, reply);
  return { email: user.email };
});

app.post('/api/auth/logout', async (req, reply) => {
  if (req.cookies.session) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(req.cookies.session)]);
  reply.clearCookie('session', { path: '/' });
  return { ok: true };
});

app.get('/api/me', async (req) => ({ email: (await requireUser(req)).email, examples: config.allowExamples }));

app.get('/api/projects', async (req) => {
  const user = await requireUser(req);
  const rows = await query<Project & { status: string; framework: string; commit_message: string; last_at: Date }>(
    `SELECT p.*, d.status, d.framework, d.commit_message, d.created_at AS last_at FROM projects p
     LEFT JOIN LATERAL (SELECT * FROM deployments WHERE project_id = p.id ORDER BY created_at DESC LIMIT 1) d ON true
     WHERE p.user_id = $1 ORDER BY p.created_at DESC`, [user.id]);
  return rows.map(publicProject);
});

app.post('/api/projects', async (req, reply) => {
  const user = await requireUser(req);
  const input = createProject.parse(req.body);
  if (!isAllowedSource(input.repoUrl, config.allowExamples)) throw new HttpError(400, 'Use a public GitHub link, such as https://github.com/owner/repo');
  const base = slugify(input.name);
  let project: Project | undefined;
  for (let attempt = 0; !project && attempt < 5; attempt++) {
    const slug = attempt === 0 ? base : `${base}-${randomToken().slice(0, 5)}`;
    project = await one<Project>(
      `INSERT INTO projects (user_id, name, slug, repo_url, branch, root_dir, health_path, env_encrypted, webhook_secret)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (slug) DO NOTHING RETURNING *`,
      [user.id, input.name, slug, input.repoUrl, input.branch || null, input.rootDir, input.healthPath,
        encrypt(JSON.stringify(input.env), config.encryptionKey), randomToken()]);
  }
  if (!project) throw new HttpError(409, 'Could not find a free address, try another name');
  const deployment = await createDeployment(project, 'created');
  return reply.code(201).send({ ...publicProject(project), deploymentId: deployment.id });
});

app.get('/api/projects/:id', async (req) => {
  const project = await ownProject(req);
  const [deployments, events, traffic, stats] = await Promise.all([
    query<Deployment>('SELECT * FROM deployments WHERE project_id = $1 ORDER BY created_at DESC LIMIT 30', [project.id]),
    query('SELECT * FROM events WHERE project_id = $1 ORDER BY id DESC LIMIT 30', [project.id]),
    query("SELECT minute, requests, errors, latency_ms_total FROM traffic WHERE project_id = $1 AND minute > now() - interval '30 minutes' ORDER BY minute", [project.id]),
    one(`SELECT count(*) AS total, count(*) FILTER (WHERE status = 'failed') AS failed,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY total_ms) FILTER (WHERE status <> 'failed') AS median_ms
         FROM deployments WHERE project_id = $1`, [project.id]),
  ]);
  return {
    project: publicProject(project), deployments, events, traffic, stats,
    env: project.env_encrypted ? JSON.parse(decrypt(project.env_encrypted, config.encryptionKey)) : {},
    webhook: { path: `/api/webhooks/github/${project.id}`, secret: project.webhook_secret },
  };
});

app.patch('/api/projects/:id', async (req) => {
  const project = await ownProject(req);
  const input = updateProject.parse(req.body);
  if (input.repoUrl && !isAllowedSource(input.repoUrl, config.allowExamples)) throw new HttpError(400, 'Use a public GitHub link');
  const updated = await one<Project>(
    'UPDATE projects SET repo_url = $2, branch = $3, root_dir = $4, health_path = $5, auto_rollback = $6, env_encrypted = $7 WHERE id = $1 RETURNING *',
    [project.id, input.repoUrl ?? project.repo_url, input.branch === undefined ? project.branch : input.branch || null,
      input.rootDir ?? project.root_dir, input.healthPath ?? project.health_path, input.autoRollback ?? project.auto_rollback,
      input.env ? encrypt(JSON.stringify(input.env), config.encryptionKey) : project.env_encrypted]);
  await projectChanged(project.id);
  return publicProject(updated!);
});

app.delete('/api/projects/:id', async (req) => {
  const project = await ownProject(req);
  const busy = await one("SELECT 1 AS x FROM deployments WHERE project_id = $1 AND status IN ('queued', 'building', 'checking')", [project.id]);
  if (busy) throw new HttpError(409, 'Wait for the current deployment to finish first');
  const deployments = await query<{ id: string; image: string | null }>('SELECT id, image FROM deployments WHERE project_id = $1', [project.id]);
  await query('DELETE FROM projects WHERE id = $1', [project.id]);
  await redis.publish(channels.routes, project.id);
  await enqueue({ kind: 'destroy', deployments });
  return { ok: true };
});

app.post('/api/projects/:id/deployments', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) =>
  reply.code(202).send(await createDeployment(await ownProject(req), 'manual')));

app.post('/api/deployments/:id/rollback', async (req, reply) => {
  const deployment = await ownDeployment(req);
  if (!['standby', 'retired', 'rolled_back'].includes(deployment.status) || !deployment.image) {
    throw new HttpError(409, 'This version can no longer be restored');
  }
  await enqueue({ kind: 'rollback', deploymentId: deployment.id });
  return reply.code(202).send({ ok: true });
});

/** Opens a Server-Sent Events response: one long HTTP reply the server keeps adding to. */
function openStream(req: FastifyRequest, reply: FastifyReply): (event: string, data: unknown) => void {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);
  reply.raw.on('close', () => clearInterval(ping));
  return (event, data) => { reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
}

// One shared subscriber serves every open dashboard, instead of one Redis connection per viewer.
const listeners = new Map<string, Set<(message: string) => void>>();
const subscriber = redisConnection();
subscriber.on('message', (channel, message) => listeners.get(channel)?.forEach((listener) => listener(message)));

async function listen(channel: string, listener: (message: string) => void, reply: FastifyReply): Promise<void> {
  const set = listeners.get(channel) ?? new Set();
  listeners.set(channel, set.add(listener));
  reply.raw.on('close', () => {
    set.delete(listener);
    if (!set.size && listeners.get(channel) === set) { listeners.delete(channel); void subscriber.unsubscribe(channel); }
  });
  await subscriber.subscribe(channel);
}

app.get('/api/projects/:id/stream', async (req, reply) => {
  const project = await ownProject(req);
  const send = openStream(req, reply);
  await listen(channels.project(project.id), () => send('changed', {}), reply);
  send('changed', {});
});

app.get('/api/deployments/:id/logs', async (req, reply) => {
  const deployment = await ownDeployment(req);
  const send = openStream(req, reply);
  let last = 0;
  let waiting: LogLine[] | null = [];
  const deliver = (lines: LogLine[]) => {
    const fresh = lines.filter((line) => line.id > last);
    if (!fresh.length) return;
    last = fresh.at(-1)!.id;
    send('lines', fresh);
  };
  // Subscribe before reading the history. The other order could miss lines written in between.
  await listen(channels.logs(deployment.id), (message) => {
    const lines = JSON.parse(message) as LogLine[];
    if (waiting) waiting.push(...lines); else deliver(lines);
  }, reply);
  deliver(await query<LogLine>('SELECT id, stream, line, created_at FROM logs WHERE deployment_id = $1 ORDER BY id', [deployment.id]));
  const queued = waiting;
  waiting = null;
  deliver(queued);
});

app.post('/api/webhooks/github/:id', async (req, reply) => {
  const project = await one<Project>('SELECT * FROM projects WHERE id = $1', [idOf(req)]);
  const signature = req.headers['x-hub-signature-256'] as string | undefined;
  if (!project || !verifyGithubSignature(req.rawBody ?? Buffer.alloc(0), project.webhook_secret, signature)) {
    throw new HttpError(401, 'Invalid signature');
  }
  if (req.headers['x-github-event'] !== 'push') return { ignored: 'not a push' };
  const body = req.body as { ref?: string; deleted?: boolean; repository?: { default_branch?: string } };
  const branch = project.branch ?? body.repository?.default_branch;
  if (body.deleted || body.ref !== `refs/heads/${branch}`) return { ignored: 'different branch' };
  return reply.code(202).send({ deploymentId: (await createDeployment(project, 'push')).id });
});

setInterval(() => void query('DELETE FROM sessions WHERE expires_at < now()').catch(() => undefined), 3_600_000).unref();
await app.listen({ port: config.apiPort, host: '0.0.0.0' });
console.log(`api on ${config.apiPort}`);
process.on('SIGTERM', () => process.exit(0));
