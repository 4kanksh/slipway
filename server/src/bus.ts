import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config.js';
import type { Job } from './types.js';

/** BullMQ requires maxRetriesPerRequest: null on connections that block while waiting for jobs. */
export const redisConnection = () => new Redis(config.redisUrl, { maxRetriesPerRequest: null });

export const QUEUE = 'jobs';
export const channels = {
  /** The proxy clears its routing cache when this fires. */
  routes: 'routes',
  project: (id: string) => `project:${id}`,
  logs: (deploymentId: string) => `logs:${deploymentId}`,
};

export const redis = redisConnection();
export const queue = new Queue<Job>(QUEUE, { connection: redisConnection() });

export async function enqueue(job: Job): Promise<void> {
  await queue.add(job.kind, job, { removeOnComplete: 200, removeOnFail: 200 });
}

export async function projectChanged(projectId: string): Promise<void> {
  await redis.publish(channels.project(projectId), 'changed');
}
