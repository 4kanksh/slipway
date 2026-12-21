import express from 'express';

const app = express();
const started = Date.now();

app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/version', (_req, res) => res.json({ version: '1.0' }));
app.get('/', (_req, res) => res.send(`<!doctype html><meta name="viewport" content="width=device-width"><title>Harbor Coffee</title>
<style>body{margin:0;font-family:system-ui;background:#1d4ed8;color:#fff;display:grid;place-content:center;min-height:100vh;text-align:center}
h1{font-size:4rem;margin:0}p{font-size:1.3rem;opacity:.9}b{background:#fff;color:#1d4ed8;padding:.5rem 1rem;border-radius:99px}</style>
<h1>Harbor Coffee</h1><p>Fresh beans, shipped weekly.</p><div><b>version 1.0</b></div>`));
app.listen(process.env.PORT, () => console.log('Store 1.0 listening on ' + process.env.PORT));
