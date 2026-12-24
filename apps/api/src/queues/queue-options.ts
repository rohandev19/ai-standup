import '../common/load-env';
import type { DefaultJobOptions, WorkerOptions } from 'bullmq';
import { redisTls } from '../common/redis/redis-tls';

const redisUrl = process.env.REDIS_URL || process.env.REDIS_TLS_URL;
const url = redisUrl ? new URL(redisUrl) : null;

export const REDIS_CONNECTION = {
  host: url ? url.hostname : process.env.REDIS_HOST || 'localhost',
  port: parseInt((url ? url.port : process.env.REDIS_PORT) || '6379', 10),
  username: url?.username ? decodeURIComponent(url.username) : undefined,
  password: url
    ? decodeURIComponent(url.password) || undefined
    : process.env.REDIS_PASSWORD || undefined,
  tls: redisTls(),
  connectTimeout: 3000,
  keepAlive: 30000,
  // Adding a job fails at once while Redis is away, so no request has to wait for it
  enableOfflineQueue: false,
  maxRetriesPerRequest: null, // Required by BullMQ
  // Never give up: queues and workers that stop retrying stay dead until the API restarts.
  retryStrategy: (times: number) => Math.min(times * 500, 10_000),
};

export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  // Jobs hold emails and invite/reset tokens, so finished ones must not stay in Redis forever.
  // One day is also long enough for a fixed jobId to stop the same day from being queued twice.
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export const WORKER_OPTIONS: Pick<
  WorkerOptions,
  'connection' | 'drainDelay' | 'stalledInterval'
> = {
  // Workers must wait for Redis. When their commands fail at once instead, BullMQ
  // repeats them without a pause, and that freezes the whole API for good.
  connection: { ...REDIS_CONNECTION, enableOfflineQueue: true },
  // Seconds. Hosted Redis bills or caps the number of commands, and idle workers send
  // most of them. A new job wakes a waiting worker at once, so this delays nothing.
  drainDelay: 60,
  // Milliseconds. A job that was cut off by a crash starts again after one or two of these.
  stalledInterval: 5 * 60_000,
};
