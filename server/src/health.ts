import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { containerName } from './docker.js';

export interface Probe {
  ok: boolean;
  detail: string;
  /** The app cannot recover, so there is no point in waiting longer. */
  fatal?: boolean;
}

/** Asks an app for a page. The app sees "localhost" as the host, because Django and others reject names they do not know. */
export function request(host: string, port: number, path: string, timeoutMs: number): Promise<Probe> {
  return new Promise((resolve) => {
    const req = http.get({
      host, port, path, agent: false, signal: AbortSignal.timeout(timeoutMs),
      headers: { host: `localhost:${port}`, 'user-agent': 'slipway-health' },
    }, (response) => {
      const status = response.statusCode ?? 0;
      resolve({ ok: status >= 200 && status < 400, detail: `HTTP ${status}` });
      response.destroy();
    });
    req.on('error', (error: NodeJS.ErrnoException) => resolve({ ok: false, detail: error.code === 'ABORT_ERR' ? 'timed out' : error.code ?? error.name }));
  });
}

export const probe = (deploymentId: string, port: number, path: string, timeoutMs = 3000): Promise<Probe> =>
  request(containerName(deploymentId), port, path, timeoutMs);

/** Waits for several passes in a row, so an app that answers once and then crashes is not promoted. */
export async function waitUntilHealthy(check: () => Promise<Probe>, timeoutMs: number, needed = 3, gapMs = 400): Promise<Probe> {
  const deadline = Date.now() + timeoutMs;
  let passes = 0;
  let last: Probe = { ok: false, detail: 'no response' };
  while (Date.now() < deadline) {
    last = await check();
    passes = last.ok ? passes + 1 : 0;
    if (passes >= needed || last.fatal) return last;
    await sleep(gapMs);
  }
  return { ok: false, detail: last.ok ? 'unstable' : last.detail };
}
