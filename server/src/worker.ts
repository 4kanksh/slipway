import { Worker } from 'bullmq';
import { QUEUE, redisConnection } from './bus.js';
import { config } from './config.js';
import { migrate } from './db.js';
import { deploy, rollback } from './deploy.js';
import { removeContainer, removeImage } from './docker.js';
import { Monitor } from './monitor.js';
import type { Job } from './types.js';

await migrate();

const worker = new Worker<Job>(QUEUE, async ({ data }) => {
  if (data.kind === 'deploy') return deploy(data.deploymentId);
  if (data.kind === 'rollback') return rollback(data.deploymentId);
  for (const { id, image } of data.deployments) {
    await removeContainer(id);
    if (image) await removeImage(image);
  }
}, { connection: redisConnection(), concurrency: config.buildConcurrency, lockDuration: 60_000 });

worker.on('failed', (job, error) => console.error('job failed', job?.id, error));
worker.on('error', (error) => console.error('worker', error.message));

const monitor = new Monitor();
void monitor.start();
console.log(`worker ready, ${config.buildConcurrency} builds at a time`);

process.on('SIGTERM', async () => {
  monitor.stop();
  // Waits for running builds to finish instead of cutting them off.
  await worker.close();
  process.exit(0);
});
