import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ago, api, type Project } from './api';
import { ProjectPage } from './ProjectPage';
import './style.css';
import { ErrorText, Field, parseEnv, Status, useAction } from './ui';

interface Me { email: string; examples: boolean }
const go = (path: string) => { location.hash = path; };

function useHash(): string {
  const [hash, setHash] = useState(location.hash.slice(1));
  useEffect(() => {
    const update = () => setHash(location.hash.slice(1));
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return hash;
}

const Mark = () => <span className="flex items-center gap-2 font-semibold"><img src="/icon.svg" alt="" className="size-7" />Slipway</span>;

function SignIn({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, run } = useAction();
  const signup = mode === 'signup';
  return (
    <main className="grid min-h-screen md:grid-cols-[1.1fr_1fr]">
      <section className="flex flex-col justify-between bg-deck p-8 text-white md:p-14">
        <Mark />
        <div className="max-w-md py-12">
          <h1 className="text-4xl leading-tight font-semibold text-balance md:text-5xl">From a GitHub link to a live site.</h1>
          <p className="mt-5 text-lg text-white/75">Slipway builds your code, checks that it works, and puts the last good version back if a release breaks.</p>
        </div>
        <span />
      </section>
      <section className="flex items-center p-8 md:p-14">
        <form className="w-full max-w-sm space-y-4" onSubmit={run(async () => { await api(`/auth/${mode}`, 'POST', { email, password }); onDone(); })}>
          <h2 className="text-xl font-semibold">{signup ? 'Create an account' : 'Sign in'}</h2>
          <Field label="Email"><input className="field" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Password" hint={signup ? 'At least 8 characters' : undefined}>
            <input className="field" type="password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <ErrorText>{error}</ErrorText>
          <button className="btn-main w-full" disabled={busy}>{signup ? 'Create account' : 'Sign in'}</button>
          <button type="button" className="text-sm text-muted underline" onClick={() => setMode(signup ? 'login' : 'signup')}>
            {signup ? 'I already have an account' : 'Create a new account'}
          </button>
        </form>
      </section>
    </main>
  );
}

function Projects() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const load = () => api<Project[]>('/projects').then((p) => { setProjects(p); setError(''); }, (e) => setError(e.message));
    void load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Projects</h1>
        <button className="btn-main" onClick={() => go('/new')}>New project</button>
      </div>
      <ErrorText>{error}</ErrorText>
      {projects?.length === 0 && (
        <div className="panel p-10">
          <h2 className="text-lg font-semibold">Deploy your first project</h2>
          <p className="mt-1 max-w-md text-muted">Paste a public GitHub link. Slipway works out how to build it and gives you an address.</p>
        </div>
      )}
      {!!projects?.length && (
        <ul className="panel divide-y divide-line">
          {projects.map((p) => (
            <li key={p.id}>
              <a href={`#/projects/${p.id}`} className="grid items-center gap-x-6 gap-y-1 p-4 hover:bg-paper md:grid-cols-[1.4fr_1fr_1fr_6rem]">
                <span><span className="font-semibold">{p.name}</span><span className="block text-sm text-muted">{p.url.replace('http://', '')}</span></span>
                <span className="text-sm text-muted">{p.framework ?? 'Not detected yet'}</span>
                <Status value={p.status} />
                <span className="text-sm text-muted">{p.last_at && ago(p.last_at)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const EXAMPLES = ['store-v1', 'react-app', 'fastapi-app', 'static-site'];
const nameFrom = (url: string) => url.replace(/\/$/, '').replace(/\.git$/, '').split('/').pop() ?? '';

function NewProject({ examples }: { examples: boolean }) {
  const [name, setName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [rootDir, setRootDir] = useState('');
  const [healthPath, setHealthPath] = useState('/');
  const [env, setEnv] = useState('');
  const { error, busy, run } = useAction();
  const create = run(async () => {
    const project = await api<Project>('/projects', 'POST', { name, repoUrl, branch, rootDir, healthPath, env: parseEnv(env) });
    go(`/projects/${project.id}`);
  });
  const changeRepo = (url: string) => {
    // Keep suggesting a name until the user types their own.
    if (!name || name === nameFrom(repoUrl)) setName(nameFrom(url));
    setRepoUrl(url);
  };
  return (
    <form className="max-w-xl space-y-5" onSubmit={create}>
      <h1 className="text-2xl font-semibold">New project</h1>
      <Field label="Repository" hint="A public GitHub link">
        <input className="field" required placeholder="https://github.com/owner/repo" value={repoUrl} onChange={(e) => changeRepo(e.target.value)} />
      </Field>
      {examples && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">Or try an example:
          {EXAMPLES.map((e) => <button key={e} type="button" className="btn !px-2.5 !py-1" onClick={() => { changeRepo(`example://${e}`); setHealthPath(e.startsWith('store') ? '/health' : '/'); }}>{e}</button>)}
        </div>
      )}
      <Field label="Name"><input className="field" required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Health check path" hint="Slipway opens this path to decide whether a version works">
        <input className="field font-mono" required value={healthPath} onChange={(e) => setHealthPath(e.target.value)} />
      </Field>
      <details className="panel p-4">
        <summary className="cursor-pointer text-sm font-medium">More settings</summary>
        <div className="mt-4 space-y-4">
          <Field label="Branch" hint="Leave empty for the default branch"><input className="field" value={branch} onChange={(e) => setBranch(e.target.value)} /></Field>
          <Field label="Folder" hint="Only if the app is not at the top of the repository"><input className="field" value={rootDir} onChange={(e) => setRootDir(e.target.value)} /></Field>
          <Field label="Environment variables" hint="One NAME=value per line. Stored encrypted."><textarea className="field font-mono" rows={4} value={env} onChange={(e) => setEnv(e.target.value)} /></Field>
        </div>
      </details>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2"><button className="btn-main" disabled={busy}>Deploy</button><button type="button" className="btn" onClick={() => go('/')}>Cancel</button></div>
    </form>
  );
}

function App() {
  const hash = useHash();
  const [me, setMe] = useState<Me | null | undefined>();
  const load = useCallback(() => { api<Me>('/me').then(setMe, () => setMe(null)); }, []);
  useEffect(load, [load]);
  if (me === undefined) return null;
  if (me === null) return <SignIn onDone={load} />;
  const id = hash.match(/^\/projects\/([0-9a-f-]+)$/)?.[1];
  return (
    <>
      <header className="bg-deck text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3">
          <a href="#/"><Mark /></a>
          <span className="flex items-center gap-4 text-sm text-white/75"><span className="hidden sm:inline">{me.email}</span>
            <button className="underline" onClick={() => api('/auth/logout', 'POST').then(() => { go('/'); setMe(null); })}>Sign out</button></span>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-8">
        {id ? <ProjectPage key={id} id={id} /> : hash === '/new' ? <NewProject examples={me.examples} /> : <Projects />}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
