import http from 'node:http';
import net from 'node:net';
import { channels, redisConnection } from './bus.js';
import { config } from './config.js';
import { migrate, one, query } from './db.js';
import { containerName } from './docker.js';

interface Route { projectId: string; host: string; port: number; deploymentId: string }

await migrate();

const routes = new Map<string, { route: Route | null; expires: number }>();
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
let generation = 0;
const clearRoutes = () => { generation++; routes.clear(); };

const subscriber = redisConnection();
await subscriber.subscribe(channels.routes);
subscriber.on('message', clearRoutes);
// Messages sent while disconnected are lost, so start fresh after reconnecting.
subscriber.on('ready', clearRoutes);

function slugFrom(host: string | undefined): string | null {
  const name = (host ?? '').split(':')[0]!.toLowerCase();
  const suffix = `.${config.baseDomain}`;
  if (!name.endsWith(suffix)) return null;
  const slug = name.slice(0, -suffix.length);
  return /^[a-z0-9-]+$/.test(slug) ? slug : null;
}

async function findRoute(slug: string): Promise<Route | null> {
  const cached = routes.get(slug);
  if (cached && cached.expires > Date.now()) return cached.route;
  const before = generation;
  const row = await one<{ project_id: string; deployment_id: string; port: number }>(
    'SELECT p.id AS project_id, d.id AS deployment_id, d.port FROM projects p JOIN deployments d ON d.id = p.active_deployment_id WHERE p.slug = $1', [slug]);
  const route = row ? { projectId: row.project_id, deploymentId: row.deployment_id, host: containerName(row.deployment_id), port: row.port } : null;
  if (routes.size > 10_000) routes.clear();
  // If traffic was switched while this query ran, its answer may be old. Use it once but do not cache it.
  if (before === generation) routes.set(slug, { route, expires: Date.now() + (route ? 30_000 : 2_000) });
  return route;
}

interface Traffic { requests: number; errors: number; latency: number }
let traffic = new Map<string, Traffic>();

function record(projectId: string, status: number, started: number): void {
  const entry = traffic.get(projectId) ?? { requests: 0, errors: 0, latency: 0 };
  entry.requests++;
  if (status >= 500) entry.errors++;
  entry.latency += performance.now() - started;
  traffic.set(projectId, entry);
}

// Traffic is added up in memory and saved every few seconds, so requests never wait for the database.
setInterval(async () => {
  const batch = [...traffic];
  traffic = new Map();
  for (const [projectId, t] of batch) {
    await query(
      `INSERT INTO traffic (project_id, minute, requests, errors, latency_ms_total)
       SELECT id, date_trunc('minute', now()), $2, $3, $4 FROM projects WHERE id = $1
       ON CONFLICT (project_id, minute) DO UPDATE SET requests = traffic.requests + EXCLUDED.requests,
         errors = traffic.errors + EXCLUDED.errors, latency_ms_total = traffic.latency_ms_total + EXCLUDED.latency_ms_total`,
      [projectId, t.requests, t.errors, t.latency]).catch((error) => console.error('traffic', error.message));
  }
}, 3000);

function page(res: http.ServerResponse, status: number, title: string, text: string): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><title>${title}</title><body style="font:16px system-ui;display:grid;place-content:center;height:90vh;text-align:center"><h1>${title}</h1><p>${text}</p>`);
}

const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function forwardHeaders(req: http.IncomingMessage): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  for (const name of HOP_BY_HOP) delete headers[name];
  if (req.headers['transfer-encoding']) headers['transfer-encoding'] = 'chunked';
  headers['x-forwarded-for'] = req.socket.remoteAddress ?? '';
  headers['x-forwarded-host'] = req.headers.host ?? '';
  headers['x-forwarded-proto'] = 'http';
  return headers;
}

function forward(req: http.IncomingMessage, res: http.ServerResponse, route: Route, started: number, retried = false): void {
  const upstream = http.request(
    { host: route.host, port: route.port, method: req.method, path: req.url, headers: forwardHeaders(req), agent, timeout: 60_000 },
    (response) => {
      const headers = { ...response.headers };
      for (const name of HOP_BY_HOP) delete headers[name];
      headers['x-slipway-deployment'] = route.deploymentId;
      res.writeHead(response.statusCode ?? 502, headers);
      response.pipe(res);
      response.on('end', () => record(route.projectId, response.statusCode ?? 502, started));
      response.on('error', () => res.destroy());
    });
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', () => {
    if (res.destroyed) return;
    // An idle connection can be closed by the app just as it is reused. That is safe to retry for reads.
    const safe = (req.method === 'GET' || req.method === 'HEAD') && upstream.reusedSocket && !res.headersSent;
    if (safe && !retried) return forward(req, res, route, started, true);
    record(route.projectId, 502, started);
    page(res, 502, 'App not responding', 'The app is running but did not answer.');
  });
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  if (retried) upstream.end(); else req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  const started = performance.now();
  try {
    const slug = slugFrom(req.headers.host);
    const route = slug && (await findRoute(slug));
    if (!route) return page(res, 404, 'Nothing here yet', 'No live deployment uses this address.');
    forward(req, res, route, started);
  } catch (error) {
    console.error('proxy', error);
    page(res, 503, 'Temporarily unavailable', 'Please try again in a moment.');
  }
});

// WebSockets start as an HTTP request and then become a raw two-way connection.
server.on('upgrade', async (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  const slug = slugFrom(req.headers.host);
  const route = slug ? await findRoute(slug).catch(() => null) : null;
  if (!route) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
  const upstream = net.connect(route.port, route.host, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('close', () => upstream.destroy());
});

server.listen(config.proxyPort, () => console.log(`proxy on ${config.proxyPort}`));
process.on('SIGTERM', () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
