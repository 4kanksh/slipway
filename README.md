# Slipway

<a href="demo/slipway-demo.mp4"><img src="demo/slipway-demo.gif" alt="Demo: deploying a GitHub repository, releasing new versions, and an automatic rollback after a broken release" width="100%"></a>

<sub>The full 84-second demo plays above. Click it for the sharper MP4 version.</sub>

Paste a GitHub link and get a live site. If a release breaks, the last good version comes back by itself.

Slipway is a small self-hosted deployment platform, in the spirit of Vercel. It downloads a repository, works out how to build it, builds it in Docker, checks that it works, and only then sends visitors to it.

## Features

- **Deploys without configuration:** Next.js, Vite, Create React App, Node.js, Go, Django, FastAPI, Flask, Streamlit, static sites, or any Dockerfile
- **Live build logs** in the browser, with search
- **Releases without downtime:** the old version keeps serving until the new one passes its health checks
- **Automatic rollback:** a live version that starts failing is replaced by the last healthy one
- **Restore** any recent version with one click
- **Deploy on push** through signed GitHub webhooks
- Encrypted environment variables, accounts, and charts for traffic and time to go live

## Measured results

Measured on a Windows 11 laptop running Docker in WSL 2, using `e2e/run.mjs`.

| Check | Result |
|---|---|
| Requests sent while switching versions | 6,385 sent, 0 failed |
| Automatic rollback, from the first failed check | 4.1 s |
| Crash at startup detected | 4.6 s after the build |
| Public GitHub repository to live site | 11.4 s the first time, 4.7 s with a warm cache |

## Run it

You need Docker with Compose.

```sh
sh setup.sh
docker compose up -d --build
```

On Windows with WSL, double-click `start.cmd` instead. `start.cmd stop` shuts it down.

Open http://localhost:3000. Deployed apps appear at `http://<name>.localhost:8080`.

## How it works

```mermaid
flowchart LR
  B[Browser] --> W[Dashboard<br>React + nginx] --> A[API<br>Fastify]
  G[GitHub webhook] --> A
  A --> P[(PostgreSQL)]
  A --> R[(Redis queue)]
  R --> K[Worker]
  K -->|build, start, check| D[Docker]
  V[Visitor] --> X[Reverse proxy]
  X -->|live version| D
  X --> P
  K -->|switch traffic| P
```

1. The API saves a deployment and adds a job to the queue.
2. The worker clones the repository, detects the framework and builds an image.
3. It starts a container and requests the health path until it passes three times in a row.
4. One database transaction makes the new version live. Redis tells the proxy to forget its cached route.
5. The previous container stays on standby, so going back does not need a build.
6. A monitor checks every live app every 2 seconds. After 3 failures in a row it restores the last healthy version.

| Folder | Contents |
|---|---|
| `server/src/api.ts` | Accounts, projects, webhooks and live streams |
| `server/src/deploy.ts` | The deployment pipeline |
| `server/src/releases.ts` | Switching traffic, standby versions and cleanup |
| `server/src/monitor.ts` | Health monitoring and automatic rollback |
| `server/src/proxy.ts` | The reverse proxy |
| `server/src/detect.ts` | Framework detection |
| `web/` | The dashboard |
| `examples/` | Sample apps, including two that are broken on purpose |

## Tests

```sh
cd server && npm install && npm test   # unit tests
cd web && npm install && npm test      # dashboard unit tests
node e2e/run.mjs                       # real deployments, needs Slipway running
cd e2e && npm install && node connections.mjs   # browser test, needs Chrome
```

## Security

Deployed apps run without Linux capabilities, with limits on memory, CPU and processes, on a network that cannot reach the database or Redis. Passwords use scrypt, sessions are stored as hashes, and environment variables use AES-256-GCM.

**Do not open this to strangers as it is.** The worker controls Docker, which amounts to full access to the machine. Containers share the host's kernel, builds have internet access and no memory limit, and deployed apps can reach each other. A public version would need stronger isolation such as gVisor or Firecracker, and HTTPS.

## Limits

- Runs on one server
- Public GitHub repositories only
- Rollback restores code, not database changes made by the app
