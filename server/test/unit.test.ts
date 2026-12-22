import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { decrypt, encrypt, hashPassword, verifyGithubSignature, verifyPassword } from '../src/crypto.js';
import { detect } from '../src/detect.js';
import { createProject, isAllowedSource, slugify } from '../src/validate.js';

const files = (map: Record<string, string>) => async (path: string) => map[path] ?? null;
const pkg = (value: object) => JSON.stringify(value);

describe('framework detection', () => {
  it('prefers a Dockerfile and reads its port', async () => {
    const plan = await detect(files({ Dockerfile: 'FROM x\nEXPOSE 9000', 'package.json': '{}' }), 'p');
    assert.deepEqual([plan.framework, plan.port, plan.dockerfile], ['Docker', 9000, null]);
  });
  it('builds Vite apps and serves the output as static files', async () => {
    const plan = await detect(files({ 'package.json': pkg({ scripts: { build: 'vite build' }, devDependencies: { vite: '6' } }) }), 'p');
    assert.equal(plan.framework, 'Vite');
    assert.match(plan.dockerfile!, /COPY --from=build \/app\/dist/);
  });
  it('recognises Next.js before plain Node.js', async () => {
    const plan = await detect(files({ 'package.json': pkg({ scripts: { start: 'next start' }, dependencies: { next: '15' } }) }), 'p');
    assert.equal(plan.framework, 'Next.js');
  });
  it('uses npm ci only when there is a lockfile', async () => {
    const manifest = pkg({ scripts: { start: 'node .' } });
    assert.match((await detect(files({ 'package.json': manifest }), 'p')).dockerfile!, /npm install/);
    assert.match((await detect(files({ 'package.json': manifest, 'package-lock.json': '{}' }), 'p')).dockerfile!, /npm ci/);
  });
  it('recognises FastAPI, Flask, Streamlit and plain HTML', async () => {
    for (const [name, requirement] of [['FastAPI', 'fastapi==1'], ['Flask', 'Flask'], ['Streamlit', 'streamlit']] as const) {
      assert.equal((await detect(files({ 'requirements.txt': requirement, 'main.py': '' }), 'p')).framework, name);
    }
    assert.equal((await detect(files({ 'index.html': '' }), 'p')).framework, 'Static');
  });
  it('recognises Go, even with a package.json for CSS tools', async () => {
    const plan = await detect(files({ 'go.mod': 'module x', 'package.json': '{}' }), 'p');
    assert.deepEqual([plan.framework, plan.port], ['Go', 8080]);
    assert.match(plan.dockerfile!, /go build/);
  });
  it('runs Django with the wsgi module that manage.py points to', async () => {
    const manage = "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'mysite.settings')";
    const plan = await detect(files({ 'requirements.txt': 'Django==5.1', 'manage.py': manage }), 'p');
    assert.equal(plan.framework, 'Django');
    assert.match(plan.dockerfile!, /"gunicorn","mysite\.wsgi"/);
    await assert.rejects(detect(files({ 'requirements.txt': 'django', 'manage.py': '' }), 'p'), /settings module/);
  });
  it('explains what is missing when nothing matches', async () => {
    await assert.rejects(detect(files({}), 'p'), /Could not detect/);
  });
});

describe('input validation', () => {
  it('accepts only public GitHub repositories', () => {
    assert.ok(isAllowedSource('https://github.com/owner/repo', false));
    assert.ok(isAllowedSource('https://github.com/owner/repo.git', false));
    for (const bad of ['http://github.com/a/b', 'https://github.com.evil.io/a/b', 'https://user@github.com/a/b', 'file:///etc',
      'http://169.254.169.254/latest', '--upload-pack=x', 'ext::sh -c id', 'https://github.com/a/b/../../c', 'example://store']) {
      assert.equal(isAllowedSource(bad, false), false, bad);
    }
    assert.equal(isAllowedSource('example://../../etc', true), false);
  });
  it('rejects branches and folders that could be misused', () => {
    const base = { name: 'app', repoUrl: 'https://github.com/a/b' };
    for (const extra of [{ branch: '--upload-pack=id' }, { rootDir: '../..' }, { rootDir: '/etc' }, { healthPath: 'http://evil' },
      { env: { 'BAD NAME': 'x' } }, { env: { OK: 'line\nEXTRA=1' } }]) {
      assert.equal(createProject.safeParse({ ...base, ...extra }).success, false, JSON.stringify(extra));
    }
    assert.ok(createProject.safeParse({ ...base, branch: 'feature/new-ui', rootDir: 'apps/web', env: { A_1: 'x=y' } }).success);
  });
  it('makes safe addresses from names', () => {
    assert.equal(slugify('  My Cool App!! '), 'my-cool-app');
    assert.equal(slugify('!!!'), 'app');
  });
});

describe('crypto', () => {
  const key = 'a'.repeat(64);
  it('decrypts what it encrypts and detects tampering', () => {
    const sealed = encrypt('SECRET=1', key);
    assert.equal(decrypt(sealed, key), 'SECRET=1');
    const [iv, tag, data] = sealed.split('.');
    const changed = Buffer.from(data!, 'base64');
    changed[0]! ^= 1;
    assert.throws(() => decrypt([iv, tag, changed.toString('base64')].join('.'), key));
  });
  it('checks passwords', async () => {
    const hash = await hashPassword('correct horse');
    assert.ok(await verifyPassword('correct horse', hash));
    assert.equal(await verifyPassword('wrong', hash), false);
  });
  it('checks GitHub signatures', () => {
    const body = Buffer.from('{"a":1}');
    const good = `sha256=${createHmac('sha256', 's').update(body).digest('hex')}`;
    assert.ok(verifyGithubSignature(body, 's', good));
    assert.equal(verifyGithubSignature(Buffer.from('{"a":2}'), 's', good), false);
    assert.equal(verifyGithubSignature(body, 's', undefined), false);
  });
});
