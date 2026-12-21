import { setTimeout as sleep } from 'node:timers/promises';
import { containerName } from './docker.js';

export interface Probe {
  ok: boolean;
  detail: string;
  /** The app cannot recover, so there is no point in waiting longer. */
  fatal?: boolean;
}

export async function probe(deploymentId: string, port: number, path: string, timeoutMs = 3000): Promise<Probe> {
  try {
    const response = await fetch(`http://${containerName(deploymentId)}:${port}${path}`, {
      redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'slipway-health' },
    });
    await response.body?.cancel();
    return { ok: response.status < 400, detail: `HTTP ${response.status}` };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return { ok: false, detail: cause ?? (error as Error).name };
  }
}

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
