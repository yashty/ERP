import { Redis } from 'ioredis';
import { config } from './config.ts';
import { logger } from './logger.ts';

// BullMQ requires maxRetriesPerRequest to be null.
export const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
redis.on('error', (error) => logger.error({ err: error }, 'Redis connection error'));
