import { handlers } from './handlers.ts';
import { disconnectDatabase } from './kernel/db.ts';
import { Dispatcher, startWorker } from './kernel/jobs.ts';
import { logger } from './kernel/logger.ts';
import { redis } from './kernel/redis.ts';

const dispatcher = new Dispatcher();
const worker = startWorker(handlers);
dispatcher.start();
logger.info('Worker started');

async function stop(): Promise<void> {
  await dispatcher.stop();
  await worker.close();
  await Promise.allSettled([disconnectDatabase(), redis.quit()]);
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
