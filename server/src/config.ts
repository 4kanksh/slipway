function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  databaseUrl: required('DATABASE_URL'),
  redisUrl: required('REDIS_URL'),
  /** 32-byte hex key used to encrypt project environment variables. */
  encryptionKey: required('ENCRYPTION_KEY'),
  apiPort: Number(process.env.API_PORT ?? 4000),
  proxyPort: Number(process.env.PROXY_PORT ?? 8080),
  /** Apps are served at <slug>.<baseDomain>. Browsers resolve *.localhost to this machine. */
  baseDomain: process.env.BASE_DOMAIN ?? 'localhost',
  publicProxyPort: process.env.PUBLIC_PROXY_PORT ?? '8080',
  dashboardOrigin: process.env.DASHBOARD_ORIGIN ?? 'http://localhost:3000',
  secureCookies: process.env.SECURE_COOKIES === 'true',
  appsNetwork: process.env.APPS_NETWORK ?? 'slipway-apps',
  /** Lets projects use example://<name>, which copies a folder from /examples. For demos and tests. */
  allowExamples: process.env.ALLOW_EXAMPLES === 'true',
  examplesDir: process.env.EXAMPLES_DIR ?? '/examples',
  buildConcurrency: Number(process.env.BUILD_CONCURRENCY ?? 2),
  buildTimeoutMs: Number(process.env.BUILD_TIMEOUT_MS ?? 10 * 60_000),
  healthTimeoutMs: Number(process.env.HEALTH_TIMEOUT_MS ?? 45_000),
  monitorIntervalMs: Number(process.env.MONITOR_INTERVAL_MS ?? 2_000),
  monitorFailures: Number(process.env.MONITOR_FAILURES ?? 3),
  appMemory: process.env.APP_MEMORY ?? '256m',
  appCpus: process.env.APP_CPUS ?? '0.5',
};
