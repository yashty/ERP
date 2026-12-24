import { createApp } from './app.ts';
import { config } from './kernel/config.ts';
import { disconnectDatabase } from './kernel/db.ts';
import { logger } from './kernel/logger.ts';
import { startMetrics, stopMetrics } from './kernel/metrics.ts';
import { closePdf } from './kernel/pdf.ts';
import { redis } from './kernel/redis.ts';
import { flushErrors } from './kernel/report-error.ts';

const server = createApp().listen(config.PORT, (error) => {
  if (error) throw error;
  logger.info({ port: config.PORT }, 'API started');
});

await startMetrics();

function stop(): void {
  server.close(() => {
    void Promise.allSettled([closePdf(), disconnectDatabase(), redis.quit(), stopMetrics(), flushErrors()]).then(() => process.exit(0));
  });
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
