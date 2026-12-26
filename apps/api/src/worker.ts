import { daily, morning } from './daily.ts';
import { handlers } from './handlers.ts';
import { disconnectDatabase } from './kernel/db.ts';
import { Dispatcher, startWorker } from './kernel/jobs.ts';
import { logger } from './kernel/logger.ts';
import { startMetrics, stopMetrics, watchOutbox } from './kernel/metrics.ts';
import { redis } from './kernel/redis.ts';
import { flushErrors } from './kernel/report-error.ts';

const dispatcher = new Dispatcher();
const worker = startWorker(handlers, { daily, morning });
dispatcher.start();
watchOutbox(() => dispatcher.health());
await startMetrics();
logger.info('Worker started');

async function stop(): Promise<void> {
  await stopMetrics();
  await dispatcher.stop();
  await worker.close();
  await Promise.allSettled([disconnectDatabase(), redis.quit(), flushErrors()]);
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
