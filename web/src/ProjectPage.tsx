import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api, seconds, type Deployment, type Detail, type LogLine, type Traffic } from './api';
import { BuildTimeChart } from './BuildTimeChart';
import { searchLines } from './searchLines';
import { ErrorText, Field, isBusy, parseEnv, Status, useAction, useStream } from './ui';

const LOG_COLOR: Record<string, string> = { system: 'text-[#ffc87a]', error: 'text-[#ff9d94]', build: 'text-[#c6d4dd]' };

function Logs({ deploymentId }: { deploymentId: string }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [search, setSearch] = useState('');
  const matches = searchLines(lines, search);
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useStream(`/api/deployments/${deploymentId}/logs`, 'lines', (data) => {
    const fresh = JSON.parse(data) as LogLine[];
    // After a reconnect the server resends the history, so skip lines already shown.
    setLines((old) => [...old, ...fresh.filter((l) => l.id > (old.at(-1)?.id ?? 0))]);
  });
  useEffect(() => { if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines, search]);
  return (
    <>
      <div className="flex items-center gap-3 px-4 pb-3">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the log" aria-label="Search the log" className="field mt-0 max-w-64" />
        <span role="status" className="text-sm text-muted tabular-nums">{search.trim() && `${matches.length} of ${lines.length} lines`}</span>
      </div>
      <div ref={box} tabIndex={0} aria-label="Build log" className="h-80 overflow-auto rounded-b-lg bg-deck p-4 font-mono text-xs leading-5"
        onScroll={(e) => { const b = e.currentTarget; follow.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40; }}>
        {matches.length === 0 && <p className="text-white/60">{lines.length ? 'No lines match' : 'Waiting for output'}</p>}
        {matches.map(({ line, parts }) => (
          <div key={line.id} className={`break-words whitespace-pre-wrap ${LOG_COLOR[line.stream] ?? ''}`}>
            {parts.map((part, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-[#ffc87a] text-ink">{part}</mark> : part))}
          </div>
        ))}
      </div>
    </>
  );
}

function TrafficChart({ traffic }: { traffic: Traffic[] }) {
  const now = Math.floor(Date.now() / 60_000);
  const byMinute = new Map(traffic.map((t) => [Math.floor(new Date(t.minute).getTime() / 60_000), t]));
  const bars = Array.from({ length: 30 }, (_, i) => byMinute.get(now - 29 + i));
  const max = Math.max(1, ...bars.map((b) => b?.requests ?? 0));
  const total = traffic.reduce((sum, t) => sum + t.requests, 0);
  const errors = traffic.reduce((sum, t) => sum + t.errors, 0);
  const latency = total ? traffic.reduce((sum, t) => sum + t.latency_ms_total, 0) / total : 0;
  return (
    <section className="panel p-5">
      <h2 className="font-semibold">Traffic, last 30 minutes</h2>
      <p className="mt-1 text-sm text-muted tabular-nums">{total.toLocaleString()} requests, {errors.toLocaleString()} errors, {latency.toFixed(1)} ms average</p>
      <div className="mt-4 flex h-20 items-end gap-0.5 border-b border-line" role="img" aria-label={`${total} requests and ${errors} errors in the last 30 minutes`}>
        {bars.map((b, i) => (
          <div key={i} className="flex h-full flex-1 flex-col justify-end" title={b ? `${b.requests} requests, ${b.errors} errors` : 'No requests'}>
            {b && <><div className="bg-red-600" style={{ height: `${(b.errors / max) * 100}%` }} />
              <div className="bg-[#1d6fa5]" style={{ height: `${((b.requests - b.errors) / max) * 100}%`, minHeight: 2 }} /></>}
          </div>
        ))}
      </div>
    </section>
  );
}

const EVENT_COLOR: Record<string, string> = {
  deployed: '#15803d', auto_rollback: '#c2610c', rollback: '#1d6fa5', failed: '#b91c1c', unhealthy: '#b91c1c', recovered: '#15803d',
};

function Settings({ detail, onSaved }: { detail: Detail; onSaved: () => void }) {
  const { project } = detail;
  const [repoUrl, setRepoUrl] = useState(project.repo_url);
  const [branch, setBranch] = useState(project.branch ?? '');
  const [rootDir, setRootDir] = useState(project.root_dir);
  const [healthPath, setHealthPath] = useState(project.health_path);
  const [autoRollback, setAutoRollback] = useState(project.auto_rollback);
  const [env, setEnv] = useState(Object.entries(detail.env).map(([k, v]) => `${k}=${v}`).join('\n'));
  const [saved, setSaved] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const save = useAction();
  const remove = useAction();
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <form className="panel space-y-4 p-5" onChange={() => setSaved(false)} onSubmit={save.run(async () => {
        await api(`/projects/${project.id}`, 'PATCH', { repoUrl, branch, rootDir, healthPath, autoRollback, env: parseEnv(env) });
        setSaved(true); onSaved();
      })}>
        <h2 className="font-semibold">Build and health</h2>
        <Field label="Repository"><input className="field" required value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} /></Field>
        <Field label="Branch"><input className="field" placeholder="Default branch" value={branch} onChange={(e) => setBranch(e.target.value)} /></Field>
        <Field label="Folder"><input className="field" placeholder="Top of the repository" value={rootDir} onChange={(e) => setRootDir(e.target.value)} /></Field>
        <Field label="Health check path"><input className="field font-mono" required value={healthPath} onChange={(e) => setHealthPath(e.target.value)} /></Field>
        <Field label="Environment variables" hint="Changes apply from the next deployment"><textarea className="field font-mono" rows={4} value={env} onChange={(e) => setEnv(e.target.value)} /></Field>
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={autoRollback} onChange={(e) => setAutoRollback(e.target.checked)} />Roll back automatically when the live version breaks</label>
        <ErrorText>{save.error}</ErrorText>
        <button className="btn-main" disabled={save.busy}>{saved ? 'Saved' : 'Save settings'}</button>
      </form>
      <div className="space-y-6">
        <section className="panel p-5 text-sm">
          <h2 className="text-base font-semibold">Deploy on every push</h2>
          <p className="mt-1 text-muted">Add a webhook in your GitHub repository settings and choose JSON as the content type. GitHub must be able to reach this server, so this needs a public address.</p>
          <p className="mt-3 font-medium">Payload URL</p><code className="block font-mono text-xs break-all">{location.origin}{detail.webhook.path}</code>
          <p className="mt-3 font-medium">Secret</p>
          {showSecret ? <code className="block font-mono text-xs break-all">{detail.webhook.secret}</code> : <button className="underline" onClick={() => setShowSecret(true)}>Show secret</button>}
        </section>
        <section className="panel p-5">
          <h2 className="font-semibold">Delete project</h2>
          <p className="mt-1 mb-3 text-sm text-muted">Stops the app and removes its versions, logs and settings. This cannot be undone.</p>
          <ErrorText>{remove.error}</ErrorText>
          <button className="btn !border-red-300 !text-red-700" disabled={remove.busy} onClick={remove.run(async () => {
            if (!confirm(`Delete ${project.name} and all its versions?`)) return;
            await api(`/projects/${project.id}`, 'DELETE'); location.hash = '/';
          })}>Delete project</button>
        </section>
      </div>
    </div>
  );
}

export function ProjectPage({ id }: { id: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [problem, setProblem] = useState('');
  const [settings, setSettings] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const action = useAction();
  const load = useCallback(() => api<Detail>(`/projects/${id}`).then((d) => { setDetail(d); setProblem(''); }, (e) => setProblem(e.message)), [id]);

  const reload = useRef<number>(undefined);
  // Several changes often arrive together, so they are combined into one reload.
  useStream(`/api/projects/${id}/stream`, 'changed', () => { clearTimeout(reload.current); reload.current = window.setTimeout(load, 80); });
  useEffect(() => {
    void load();
    const slow = setInterval(load, 5000);
    return () => { clearTimeout(reload.current); clearInterval(slow); };
  }, [load]);

  if (!detail) return problem ? <ErrorText>{problem}</ErrorText> : <p className="text-muted">Loading project</p>;
  const { project, deployments, events, stats } = detail;
  const shown = deployments.find((d) => d.id === picked) ?? deployments[0];
  const building = deployments.some((d) => isBusy(d.status));
  const address = project.url.replace('http://', '');
  const redeploy = action.run(async () => { await api(`/projects/${id}/deployments`, 'POST'); setPicked(null); setSettings(false); await load(); });

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          {project.active_deployment_id
            ? <a className="text-[#1d6fa5] underline" href={project.url} target="_blank" rel="noreferrer">{address}</a>
            : <span className="text-muted">{address} is not live yet</span>}
        </div>
        <div className="flex gap-2">
          <button className="btn" onClick={() => setSettings(!settings)}>{settings ? 'Back to overview' : 'Settings'}</button>
          <button className="btn-main" disabled={action.busy} onClick={redeploy}>Deploy latest</button>
        </div>
      </div>
      <div className="mt-2"><ErrorText>{action.error || problem}</ErrorText></div>

      {settings ? <div className="mt-6"><Settings detail={detail} onSaved={load} /></div> : (
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1.7fr_1fr]">
          <div className="min-w-0 space-y-6">
            {shown && (
              <section className="panel">
                <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <span className="flex items-center gap-4"><Status value={shown.status} /><span className="font-mono text-sm text-muted">{shown.commit_sha?.slice(0, 7)}</span></span>
                  <span className="text-sm text-muted tabular-nums">Build {seconds(shown.build_ms)}, total {seconds(shown.total_ms)}</span>
                </div>
                {shown.error && <p className="mx-4 mb-4 rounded-md bg-red-50 p-3 text-sm break-words text-red-800">{shown.error}</p>}
                <Logs key={shown.id} deploymentId={shown.id} />
              </section>
            )}
            <section className="panel">
              <h2 className="p-4 font-semibold">Versions</h2>
              <ul className="divide-y divide-line border-t border-line">
                {deployments.map((d) => (
                  <li key={d.id} className={`flex items-center gap-4 px-4 py-3 ${d.id === shown?.id ? 'bg-paper' : ''}`}>
                    <button className="grid min-w-0 flex-1 items-center gap-x-3 gap-y-1 text-left sm:grid-cols-[9rem_1fr]" onClick={() => setPicked(d.id)} title="Show this version's log">
                      <Status value={d.status} />
                      <span className="min-w-0"><span className="block truncate text-sm">{d.commit_message ?? 'Waiting to start'}</span>
                        <span className="text-xs text-muted">{d.commit_sha?.slice(0, 7)} {d.trigger === 'push' ? 'from a push' : ''} {ago(d.created_at)}</span></span>
                    </button>
                    {d.image && ['standby', 'retired', 'rolled_back'].includes(d.status) &&
                      <button className="btn !py-1" disabled={action.busy || building} onClick={action.run(() => api(`/deployments/${d.id}/rollback`, 'POST'))}>Restore</button>}
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <div className="space-y-6">
            <section className="panel p-5">
              <h2 className="font-semibold">Activity</h2>
              {events.length === 0 && <p className="mt-2 text-sm text-muted">Releases and rollbacks will appear here.</p>}
              <ol className="mt-3 space-y-3">
                {events.slice(0, 8).map((e) => (
                  <li key={e.id} className="flex gap-3 text-sm"><span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: EVENT_COLOR[e.kind] ?? '#64748b' }} />
                    <span>{e.message}<span className="block text-xs text-muted">{ago(e.created_at)}</span></span></li>
                ))}
              </ol>
            </section>
            <TrafficChart traffic={detail.traffic} />
            <BuildTimeChart deployments={deployments} />
            <p className="px-1 text-sm text-muted tabular-nums">{stats.total} deployments, {stats.failed} failed, {seconds(stats.median_ms)} median time to live</p>
          </div>
        </div>
      )}
    </>
  );
}
