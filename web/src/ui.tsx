import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';

const STATUS: Record<string, [label: string, color: string]> = {
  queued: ['Queued', '#64748b'], building: ['Building', '#b45309'], checking: ['Checking health', '#b45309'],
  live: ['Live', '#15803d'], standby: ['Standby', '#1d6fa5'], retired: ['Retired', '#64748b'],
  failed: ['Failed', '#b91c1c'], rolled_back: ['Rolled back', '#b91c1c'],
};
export const isBusy = (status?: string) => ['queued', 'building', 'checking'].includes(status ?? '');

export function Status({ value }: { value?: string }) {
  const [label, color] = STATUS[value ?? ''] ?? ['No deployments', '#64748b'];
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-sm font-medium" style={{ color }}>
      <span className={`size-2 rounded-full ${isBusy(value) ? 'busy' : ''}`} style={{ background: color }} />{label}
    </span>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-sm font-medium">{label}{children}
      {hint && <span className="mt-1 block text-xs font-normal text-muted">{hint}</span>}
    </label>
  );
}

/**
 * Listens to a live stream while the page is on screen. Browsers allow only 6 connections per site, shared by
 * all tabs, so hidden tabs and pages the user has left must give theirs back or the dashboard would freeze.
 * The server sends the current state on every connect, so nothing is missed after a pause.
 */
export function useStream(url: string, event: string, onEvent: (data: string) => void) {
  const handler = useRef(onEvent);
  useEffect(() => { handler.current = onEvent; });
  useEffect(() => {
    let source: EventSource | undefined;
    const close = () => { source?.close(); source = undefined; };
    const update = () => {
      if (document.visibilityState === 'hidden') return close();
      if (source) return;
      source = new EventSource(url);
      source.addEventListener(event, (e) => handler.current((e as MessageEvent).data));
    };
    update();
    document.addEventListener('visibilitychange', update);
    addEventListener('pagehide', close);
    addEventListener('pageshow', update);
    return () => {
      close();
      document.removeEventListener('visibilitychange', update);
      removeEventListener('pagehide', close);
      removeEventListener('pageshow', update);
    };
  }, [url, event]);
}

/** Runs a form's action, showing its error message and blocking double submits. */
export function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<unknown>) => async (event?: SyntheticEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return { error, busy, run };
}

export const ErrorText = ({ children }: { children: string }) =>
  children ? <p role="alert" className="text-sm text-red-700">{children}</p> : null;

export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) throw new Error(`Write variables as NAME=value. Problem line: ${line}`);
    env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return env;
}
