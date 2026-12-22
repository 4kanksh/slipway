export interface BuildPlan {
  framework: string;
  port: number;
  /** null means the repository has its own Dockerfile. */
  dockerfile: string | null;
  /** Names starting with these are baked into browser code, so only these are given to the build. */
  publicEnvPrefixes: string[];
}

/** Reads a file from the project folder, or returns null if it does not exist. */
export type ReadFile = (path: string) => Promise<string | null>;

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const STATIC_IMAGE = 'nginxinc/nginx-unprivileged:1.27-alpine';

/** Single-page apps need unknown paths to fall back to index.html so client-side routes survive a refresh. */
const nginxConfig = [
  'server { listen 8080; root /usr/share/nginx/html;',
  'location / { try_files $uri $uri/ /index.html; }',
  'location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; try_files $uri =404; } }',
].join(' ');

export async function detect(read: ReadFile, cacheId: string): Promise<BuildPlan> {
  const own = await read('Dockerfile');
  if (own !== null) {
    const exposed = own.match(/^\s*EXPOSE\s+(\d+)/im)?.[1];
    return { framework: 'Docker', port: Number(exposed ?? 3000), dockerfile: null, publicEnvPrefixes: [] };
  }

  // Checked before package.json, because Go projects often have one just for their CSS tools.
  if ((await read('go.mod')) !== null) return goPlan(cacheId);

  const manifest = await read('package.json');
  if (manifest !== null) return detectNode(JSON.parse(manifest) as PackageJson, read, cacheId);

  const requirements = await read('requirements.txt');
  if (requirements !== null) return detectPython(requirements, read, cacheId);

  if ((await read('index.html')) !== null) {
    return { framework: 'Static', port: 8080, publicEnvPrefixes: [], dockerfile: staticStage('COPY . /usr/share/nginx/html') };
  }
  throw new Error('Could not detect the framework. Add a Dockerfile, go.mod, package.json, requirements.txt or index.html.');
}

function staticStage(copy: string): string {
  return [`FROM ${STATIC_IMAGE}`, `RUN echo '${nginxConfig}' > /etc/nginx/conf.d/default.conf`, copy, ''].join('\n');
}

function goPlan(cacheId: string): BuildPlan {
  const modules = `--mount=type=cache,id=go-${cacheId},target=/go/pkg/mod`;
  const compiled = `--mount=type=cache,id=gobuild-${cacheId},target=/root/.cache/go-build`;
  return {
    framework: 'Go', port: 8080, publicEnvPrefixes: [],
    // GOTOOLCHAIN=auto downloads a newer Go when go.mod asks for one. The source is copied too, for templates and static files.
    dockerfile: ['FROM golang:1.24-alpine AS build', 'WORKDIR /src', 'ENV CGO_ENABLED=0 GOTOOLCHAIN=auto', 'COPY . .',
      `RUN ${modules} ${compiled} go build -o /out/server .`, '',
      'FROM alpine:3.21', 'WORKDIR /app', 'COPY --from=build /src ./', 'COPY --from=build /out/server /usr/local/bin/server',
      'USER nobody', 'ENV PORT=8080', 'CMD ["server"]', ''].join('\n'),
  };
}

async function detectNode(pkg: PackageJson, read: ReadFile, cacheId: string): Promise<BuildPlan> {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const scripts = pkg.scripts ?? {};
  const cache = `--mount=type=cache,id=npm-${cacheId},target=/root/.npm`;

  let files = 'package.json';
  let install = 'npm install --no-audit --no-fund';
  if ((await read('package-lock.json')) !== null) {
    files = 'package.json package-lock.json';
    install = 'npm ci --no-audit --no-fund';
  } else if ((await read('pnpm-lock.yaml')) !== null) {
    files = 'package.json pnpm-lock.yaml';
    install = 'npx --yes pnpm@9 install --frozen-lockfile';
  } else if ((await read('yarn.lock')) !== null) {
    files = 'package.json yarn.lock';
    install = 'npx --yes yarn@1 install --frozen-lockfile';
  }
  // Dependencies are installed before the source is copied, so Docker reuses that layer until they change.
  const base = ['FROM node:22-alpine AS build', 'WORKDIR /app', `COPY ${files} ./`, `RUN ${cache} ${install}`, 'COPY . .'];

  if (deps.next) {
    return {
      framework: 'Next.js', port: 3000, publicEnvPrefixes: ['NEXT_PUBLIC_'],
      dockerfile: [...base, 'ENV NEXT_TELEMETRY_DISABLED=1', 'RUN npm run build', 'RUN chown -R node:node /app', 'USER node',
        'ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0', 'CMD ["npx","next","start"]', ''].join('\n'),
    };
  }

  const bundler = deps.vite ? 'Vite' : deps['react-scripts'] ? 'Create React App' : null;
  if (bundler && scripts.build) {
    const output = bundler === 'Vite' ? 'dist' : 'build';
    return {
      framework: bundler, port: 8080, publicEnvPrefixes: ['VITE_', 'REACT_APP_'],
      dockerfile: [...base, 'RUN npm run build', '', staticStage(`COPY --from=build /app/${output} /usr/share/nginx/html`)].join('\n'),
    };
  }

  if (scripts.start) {
    const build = scripts.build ? ['RUN npm run build'] : [];
    return {
      framework: deps.express ? 'Express' : 'Node.js', port: 3000, publicEnvPrefixes: [],
      dockerfile: [...base, ...build, 'USER node', 'ENV NODE_ENV=production PORT=3000', 'CMD ["npm","start"]', ''].join('\n'),
    };
  }
  throw new Error('package.json needs a "start" script, or a "build" script with Vite, Create React App or Next.js.');
}

async function detectPython(requirements: string, read: ReadFile, cacheId: string): Promise<BuildPlan> {
  const has = (name: string) => new RegExp(`^\\s*${name}\\b`, 'im').test(requirements);
  const manage = has('django') ? await read('manage.py') : null;
  if (manage !== null) {
    // manage.py names the settings module, and Django keeps wsgi.py next to the settings.
    const site = manage.match(/DJANGO_SETTINGS_MODULE['"]\s*,\s*['"]([\w.]+)\.settings/)?.[1];
    if (!site) throw new Error('Could not find the Django settings module in manage.py. Add a Dockerfile for this project.');
    return pythonPlan('Django', ['gunicorn', `${site}.wsgi`, '--bind', '0.0.0.0:8000', '--workers', '2'], cacheId, ' gunicorn');
  }

  let entry: string | undefined;
  for (const candidate of ['main.py', 'app.py', 'streamlit_app.py']) {
    if ((await read(candidate)) !== null) { entry = candidate; break; }
  }
  if (!entry) throw new Error('Python projects need a main.py, app.py or streamlit_app.py.');

  const module = entry.replace('.py', '');
  let framework = 'Python';
  let command = ['python', entry];
  if (has('fastapi')) {
    framework = 'FastAPI';
    command = ['python', '-m', 'uvicorn', `${module}:app`, '--host', '0.0.0.0', '--port', '8000'];
  } else if (has('streamlit')) {
    framework = 'Streamlit';
    command = ['python', '-m', 'streamlit', 'run', entry, '--server.port=8000', '--server.address=0.0.0.0', '--server.headless=true'];
  } else if (has('flask')) {
    framework = 'Flask';
    command = ['python', '-m', 'flask', '--app', module, 'run', '--host=0.0.0.0', '--port=8000'];
  }
  return pythonPlan(framework, command, cacheId);
}

function pythonPlan(framework: string, command: string[], cacheId: string, extraPackages = ''): BuildPlan {
  return {
    framework, port: 8000, publicEnvPrefixes: [],
    dockerfile: ['FROM python:3.12-slim', 'WORKDIR /app', 'ENV PYTHONUNBUFFERED=1 PORT=8000 HOME=/tmp', 'COPY requirements.txt ./',
      `RUN --mount=type=cache,id=pip-${cacheId},target=/root/.cache/pip pip install --cache-dir /root/.cache/pip -r requirements.txt${extraPackages}`,
      'COPY . .', 'USER nobody', `CMD ${JSON.stringify(command)}`, ''].join('\n'),
  };
}
