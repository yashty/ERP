import { createConsole } from './console/app.ts';
import { closeStore } from './console/store.ts';
import { config } from './kernel/config.ts';
import { logger } from './kernel/logger.ts';
import { redis } from './kernel/redis.ts';

if (!config.ADMIN_DATABASE_URL) throw new Error('The staff console needs ADMIN_DATABASE_URL');
const server = createConsole().listen(config.ADMIN_PORT, (error) => {
  if (error) throw error;
  logger.info({ port: config.ADMIN_PORT }, 'Staff console started');
});
const stop = () => server.close(() => void Promise.allSettled([closeStore(), redis.quit()]).then(() => process.exit(0)));
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
