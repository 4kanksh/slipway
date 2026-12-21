// Records the demo video by driving the real dashboard in Chrome. Nothing on screen is faked.
// Needs: Slipway running, Google Chrome, ffmpeg. Usage: npm install && npm run record
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HOME = 'http://localhost:3000';
const SIZE = { width: 1280, height: 720 };
const run = Date.now().toString(36).slice(-4);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, defaultViewport: SIZE, args: ['--hide-scrollbars', '--force-color-profile=srgb'] });
const page = await browser.newPage();
page.setDefaultTimeout(15_000);
let text = '';

/** Shows a caption along the bottom. It is added again after each page load. */
async function caption(message) {
  text = message;
  await page.evaluate((value) => {
    let bar = document.getElementById('demo-caption');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demo-caption';
      bar.style.cssText = 'pointer-events:none;position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9999;background:#ffb454;color:#10202c;font:600 19px "Segoe UI",sans-serif;padding:11px 20px;border-radius:8px;box-shadow:0 6px 24px #0005;width:max-content;max-width:1150px;text-align:center';
      document.body.append(bar);
    }
    bar.textContent = value;
    bar.style.display = value ? 'block' : 'none';
  }, message);
}
page.on('load', () => { if (text) caption(text).catch(() => undefined); });

async function card(title, lines) {
  await page.setContent(`<body style="margin:0;height:100vh;display:grid;align-content:center;padding:0 110px;background:#0f2a3d;color:#fff;font-family:Segoe UI,sans-serif">
    <h1 style="font-size:60px;margin:0 0 18px">${title}</h1>${lines.map((l) => `<p style="font-size:25px;margin:7px 0;color:#d5e0e7">${l}</p>`).join('')}</body>`);
}

const button = async (label) => {
  const handle = await page.waitForSelector(`::-p-xpath(//button[normalize-space()="${label}"])`, { visible: true });
  await handle.click();
};
async function fill(label, value) {
  const input = await page.waitForSelector(`::-p-xpath(//label[starts-with(normalize-space(), "${label}")]//*[self::input or self::textarea])`, { visible: true });
  await input.click({ count: 3 });
  await input.press('Backspace');
  await input.type(value, { delay: 18 });
}
const call = (path, method = 'GET', body) => page.evaluate(async (p, m, b) => {
  const r = await fetch(`/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b && JSON.stringify(b) });
  return r.json();
}, path, method, body);
async function until(id, check, limit = 120_000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const detail = await call(`/projects/${id}`);
    if (check(detail)) return detail;
    await sleep(250);
  }
  throw new Error('The demo waited too long');
}
const latest = (status) => (d) => d.deployments[0]?.status === status;
const projectId = () => page.evaluate(() => location.hash.split('/').pop());
const openDashboard = async (id) => { await page.goto(`${HOME}/#/projects/${id}`); await page.waitForSelector('[aria-label="Build log"]'); };

async function newProject(source, name, health) {
  await page.goto(`${HOME}/#/new`);
  await fill('Repository', source);
  await fill('Name', name);
  await fill('Health check path', health);
  await sleep(700);
  await button('Deploy');
  await page.waitForSelector('[aria-label="Build log"]');
  return projectId();
}
async function release(source, message) {
  await button('Settings');
  await caption(message);
  await fill('Repository', source);
  await button('Save settings');
  await page.waitForSelector('::-p-xpath(//button[normalize-space()="Saved"])');
  await sleep(500);
  await button('Deploy latest');
  await page.waitForSelector('[aria-label="Build log"]');
}

await page.goto(HOME);
await page.waitForSelector('form');
const recorder = await page.screencast({ path: 'raw.webm', ffmpegPath: process.env.FFMPEG ?? 'ffmpeg', fps: 30 });
let visitors = true;
try {
  await card('Slipway', ['Paste a GitHub link and get a live site.', 'If a release breaks, the last good version comes back by itself.']);
  await sleep(4000);

  await page.goto(HOME);
  await caption('Create an account');
  await fill('Email', `demo-${run}@example.com`);
  await fill('Password', `demo-${run}-password`);
  await button('Create account');
  await page.waitForSelector('::-p-xpath(//h1[normalize-space()="Projects"])');

  await caption('Deploy a real public GitHub repository');
  const github = await newProject('https://github.com/heroku/node-js-getting-started', `GitHub app ${run}`, '/');
  await caption('Slipway detects the framework, builds it in Docker and streams the log live');
  const first = await until(github, latest('live'));
  await caption(`Live in ${(first.deployments[0].total_ms / 1000).toFixed(1)} seconds`);
  await sleep(2500);
  await page.goto(first.project.url);
  await caption('The deployed app, on its own address');
  await sleep(3000);

  await page.goto(`${HOME}/#/`);
  await caption('Now a coffee shop site, to show what happens when releases go wrong');
  const store = await newProject('example://store-v1', `Coffee ${run}`, '/health');
  const shop = await until(store, latest('live'));
  const visit = () => new Promise((done) => http.get({ host: '127.0.0.1', port: 8080, path: '/', headers: { host: `${shop.project.slug}.localhost` } }, (r) => { r.resume(); r.on('end', done); }).on('error', done));
  const traffic = (async () => { while (visitors) { await visit(); await sleep(40); } })();
  await page.goto(shop.project.url);
  await caption('Version 1 is live');
  await sleep(2200);

  await openDashboard(store);
  await release('example://store-v2', 'Release version 2 while visitors are using the site');
  await until(store, (d) => d.deployments.length === 2 && latest('live')(d));
  await caption('Traffic moved only after version 2 passed its health checks');
  await sleep(2500);
  await page.goto(shop.project.url);
  await caption('Version 2 is live');
  await sleep(2200);

  await openDashboard(store);
  await release('example://store-crash', 'Next, a version that crashes when it starts');
  await until(store, latest('failed'));
  await caption('It never received traffic. Version 2 stayed live.');
  await sleep(3500);

  await release('example://store-leak', 'The hard case: a version that looks fine, then breaks after release');
  await until(store, (d) => d.deployments.length === 4 && latest('live')(d));
  await page.goto(shop.project.url);
  await caption('Version 4 passed its checks and went live');
  await sleep(2500);
  await openDashboard(store);
  await caption('Slipway keeps checking it every 2 seconds');
  const restored = await until(store, (d) => d.events.some((e) => e.kind === 'auto_rollback'));
  await caption(restored.events.find((e) => e.kind === 'auto_rollback').message);
  await sleep(5000);
  await page.goto(shop.project.url);
  await caption('Version 2 is back, and nobody had to do anything');
  await sleep(3000);

  text = '';
  await card('How it works', ['React dashboard, Node.js and TypeScript API', 'PostgreSQL for data, Redis and BullMQ for the build queue',
    'Docker for builds and isolated apps', 'A custom reverse proxy that switches versions without downtime']);
  // Chrome only sends frames when something changes, so nudge the still card to keep it in the video.
  for (let i = 0; i < 50; i++) { await page.evaluate((n) => { document.body.style.paddingBottom = `${n % 2}px`; }, i); await sleep(100); }
  await recorder.stop();
  execFileSync(process.env.FFMPEG ?? 'ffmpeg', ['-v', 'error', '-y', '-i', 'raw.webm', '-c:v', 'libx264', '-crf', '21', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'slipway-demo.mp4']);
  console.log('recorded slipway-demo.mp4');

  visitors = false;
  await traffic;
  await page.goto(HOME);
  for (const id of [github, store]) await call(`/projects/${id}`, 'DELETE');
} finally {
  visitors = false;
  await browser.close();
}
