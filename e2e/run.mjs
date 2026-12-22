// End-to-end test against a running Slipway. It signs up, deploys real apps and checks the results.
// Usage: node e2e/run.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const DASHBOARD = 'http://localhost:3000';
const run = Date.now().toString(36);
const agent = new http.Agent({ keepAlive: true, maxSockets: 20 });
const results = {};

class User {
  async call(method, path, body, headers = {}) {
    const response = await fetch(`${DASHBOARD}/api${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { origin: DASHBOARD, ...(body && { 'content-type': 'application/json' }), ...(this.cookie && { cookie: this.cookie }), ...headers },
    });
    const cookie = response.headers.getSetCookie()[0];
    if (cookie) this.cookie = cookie.split(';')[0];
    return { status: response.status, body: await response.json() };
  }
  async ok(...args) {
    const result = await this.call(...args);
    assert.ok(result.status < 300, `${args[0]} ${args[1]} -> ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  }
  create = (name, repoUrl, extra = {}) => this.ok('POST', '/projects', { name: `${name}-${run}`, repoUrl, ...extra });
  async until(id, what, check, timeout = 180_000) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const detail = await this.ok('GET', `/projects/${id}`);
      if (check(detail)) return detail;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(detail.deployments.slice(0, 2))}`);
      await sleep(1000);
    }
  }
  settled = (id, count) => this.until(id, `deployment ${count}`, (d) => d.deployments.length >= count
    && !['queued', 'building', 'checking'].includes(d.deployments[0].status));
  async release(id, repoUrl, count) {
    await this.ok('PATCH', `/projects/${id}`, { repoUrl });
    await this.ok('POST', `/projects/${id}/deployments`);
    return this.settled(id, count);
  }
}

/** Opens a deployed app through the proxy. */
const visit = (slug, path = '/') => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port: 8080, path, agent, headers: { host: `${slug}.localhost:8080` } }, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve({ status: response.statusCode, text }));
  });
  request.on('error', (error) => resolve({ status: 0, text: error.message }));
});

async function test(name, fn) {
  const started = Date.now();
  try { await fn(); console.log(`PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`); return true; }
  catch (error) { console.log(`FAIL ${name}\n     ${error.message}`); process.exitCode = 1; return false; }
}

const user = new User();
await user.ok('POST', '/auth/signup', { email: `e2e-${run}@example.com`, password: `pw-${run}-${run}` });

async function deploys(name, repo, framework, expected, extra) {
  const project = await user.create(name, repo, extra);
  const { deployments: [d] } = await user.settled(project.id, 1);
  assert.equal(d.status, 'live', d.error);
  assert.equal(d.framework, framework);
  const page = await visit(project.slug);
  assert.equal(page.status, 200);
  assert.match(page.text, expected);
  results[`${name} time to live`] = `${(d.total_ms / 1000).toFixed(1)}s`;
  return project;
}

const frameworks = [
  test('deploys a real GitHub repository', () => deploys('github', 'https://github.com/heroku/node-js-getting-started', 'Express', /Node/i)),
  test('deploys a React app, with client-side routes', async () => {
    const project = await deploys('react', 'example://react-app', 'Vite', /id="root"/, { env: { VITE_TITLE: 'Title from settings' } });
    const script = (await visit(project.slug)).text.match(/src="(\/assets\/[^"]+)"/)[1];
    assert.match((await visit(project.slug, script)).text, /Title from settings/);
    assert.equal((await visit(project.slug, '/some/page')).status, 200);
  }),
  test('deploys FastAPI with environment variables', () => deploys('fastapi', 'example://fastapi-app', 'FastAPI', /from settings/, { env: { GREETING: 'from settings' } })),
  test('deploys a Go app', () => deploys('go', 'example://go-app', 'Go', /Hello from Go/)),
  test('deploys a Django app', () => deploys('django', 'example://django-app', 'Django', /Hello from Django/)),
  test('deploys a static site, then deletes it', async () => {
    const project = await deploys('static', 'example://static-site', 'Static', /Hello from a static site/);
    await user.ok('DELETE', `/projects/${project.id}`);
    assert.equal((await visit(project.slug)).status, 404);
  }),
  test('reports a clear error for a missing repository', async () => {
    const project = await user.create('missing', 'https://github.com/heroku/this-repo-does-not-exist-404');
    assert.equal((await user.settled(project.id, 1)).deployments[0].status, 'failed');
  }),
];

const releases = test('release safety', async () => {
  const project = await user.create('store', 'example://store-v1', { healthPath: '/health' });
  let detail = await user.settled(project.id, 1);
  assert.equal(detail.deployments[0].status, 'live', detail.deployments[0].error);
  const version = async () => JSON.parse((await visit(project.slug, '/version')).text).version;
  assert.equal(await version(), '1.0');

  await test('  switches versions without dropping a request', async () => {
    let loading = true;
    const counts = { total: 0, failed: 0, v1: 0, v2: 0 };
    const load = Array.from({ length: 10 }, async () => {
      while (loading) {
        const { status, text } = await visit(project.slug, '/version');
        counts.total++;
        if (status !== 200) counts.failed++;
        else counts[text.includes('2.0') ? 'v2' : 'v1']++;
        await sleep(5);
      }
    });
    detail = await user.release(project.id, 'example://store-v2', 2);
    await sleep(1000);
    loading = false;
    await Promise.all(load);
    results['requests during release'] = `${counts.total} sent, ${counts.failed} failed`;
    assert.ok(counts.v1 > 0 && counts.v2 > 0, JSON.stringify(counts));
    assert.equal(counts.failed, 0);
  });

  await test('  keeps the live version when a new one crashes at start', async () => {
    detail = await user.release(project.id, 'example://store-crash', 3);
    assert.equal(detail.deployments[0].status, 'failed');
    results['crash detected in'] = `${((detail.deployments[0].total_ms - detail.deployments[0].build_ms) / 1000).toFixed(1)}s after the build`;
    assert.equal(await version(), '2.0');
  });

  await test('  rolls back by itself when a release breaks later', async () => {
    detail = await user.release(project.id, 'example://store-leak', 4);
    assert.equal(detail.deployments[0].status, 'live', detail.deployments[0].error);
    assert.equal(await version(), '4.0');
    detail = await user.until(project.id, 'automatic rollback', (d) => d.events.some((e) => e.kind === 'auto_rollback'), 60_000);
    assert.equal(await version(), '2.0');
    results['automatic rollback'] = detail.events.find((e) => e.kind === 'auto_rollback').message;
    assert.equal(detail.deployments[0].status, 'rolled_back');
  });

  await test('  restores an older version on request', async () => {
    const first = detail.deployments.at(-1);
    await user.ok('POST', `/deployments/${first.id}/rollback`);
    detail = await user.until(project.id, 'rollback', (d) => d.project.active_deployment_id === first.id, 30_000);
    assert.equal(await version(), '1.0');
    detail = await user.until(project.id, 'rollback event', (d) => d.events.some((e) => e.kind === 'rollback'), 10_000);
    results['manual rollback'] = detail.events.find((e) => e.kind === 'rollback').message;
  });
});

const security = test('security', async () => {
  const project = await user.create('private', 'example://static-site');
  const stranger = new User();
  await stranger.ok('POST', '/auth/signup', { email: `other-${run}@example.com`, password: `pw-${run}-${run}` });
  await test('  hides projects from other accounts', async () => {
    for (const [method, path] of [['GET', ''], ['DELETE', ''], ['POST', '/deployments'], ['GET', '/stream']]) {
      assert.equal((await stranger.call(method, `/projects/${project.id}${path}`)).status, 404, `${method} ${path}`);
    }
    assert.equal((await new User().call('GET', '/projects')).status, 401);
  });
  await test('  refuses requests from other sites and unsafe sources', async () => {
    assert.equal((await user.call('POST', `/projects/${project.id}/deployments`, undefined, { origin: 'http://evil.localhost:8080' })).status, 403);
    assert.equal((await user.call('POST', '/projects', { name: 'bad', repoUrl: 'http://169.254.169.254/' })).status, 400);
  });
  await test('  deploys on a signed GitHub push only', async () => {
    const { webhook } = await user.settled(project.id, 1);
    const payload = JSON.stringify({ ref: 'refs/heads/main', repository: { default_branch: 'main' } });
    const push = (secret, body = payload) => fetch(`${DASHBOARD}${webhook.path}`, {
      method: 'POST', body, headers: { 'content-type': 'application/json', 'x-github-event': 'push',
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` },
    }).then((r) => r.status);
    assert.equal(await push('wrong'), 401);
    assert.equal(await push(webhook.secret, payload.replace('heads/main', 'heads/other')), 200);
    assert.equal(await push(webhook.secret), 202);
    assert.equal((await user.settled(project.id, 2)).deployments[0].trigger, 'push');
  });
});

await Promise.all([...frameworks, releases, security]);
for (const project of await user.ok('GET', '/projects')) await user.ok('DELETE', `/projects/${project.id}`);
console.log('\nMeasured:');
for (const [name, value] of Object.entries(results)) console.log(`  ${name}: ${value}`);
agent.destroy();
