import { pino } from 'pino';
import { config } from './config.ts';

export const logger = pino({
  level: config.LOG_LEVEL,
  redact: ['req.headers.cookie', 'req.headers["x-csrf-token"]', 'token', '*.token'],
});
