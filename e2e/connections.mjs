// Browser regression test: leaving project pages must release their live connections.
// Browsers allow 6 connections per site, so leaked streams would freeze the dashboard.
// Usage: CHROME=<path to chrome> node connections.mjs (needs "npm install" in this folder and Slipway running)
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HOME = 'http://localhost:3000';
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
const call = (path, method = 'GET', body) => page.evaluate(async (p, m, b) => {
  const r = await fetch(`/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b && JSON.stringify(b) });
  return r.json();
}, path, method, body);

try {
  const run = Date.now().toString(36);
  await page.goto(HOME);
  await call('/auth/signup', 'POST', { email: `browser-${run}@example.com`, password: `pw-${run}-${run}` });
  const project = await call('/projects', 'POST', { name: `tabs ${run}`, repoUrl: 'example://static-site' });
  for (let i = 0; i < 4; i++) {
    await page.goto(`${HOME}/?visit=${i}#/projects/${project.id}`);
    await page.waitForSelector('[aria-label="Build log"]', { timeout: 8000 }).catch(() => { throw new Error(`Dashboard froze on visit ${i + 1}`); });
    await page.goto('http://nothing-here.localhost:8080/');
  }
  await page.goto(`${HOME}/?visit=last`);
  const answered = await Promise.race([call(`/projects/${project.id}`).then(() => true), new Promise((r) => setTimeout(r, 5000, false))]);
  if (!answered) throw new Error('Dashboard froze: no connection left for a normal request');
  for (let i = 0; i < 60; i++) {
    if (!(await call(`/projects/${project.id}`, 'DELETE')).error) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log('PASS live connections are released when leaving a page');
} catch (error) {
  console.log(`FAIL ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
