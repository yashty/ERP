import * as Sentry from '@sentry/node';
import { config } from './config.ts';
import { logger } from './logger.ts';
import { countError } from './metrics.ts';

/**
 * Errors nobody expected go to the log in full, and to Sentry, when it is set up, without anything a
 * customer typed: messages from the database can quote values. The request id leads back to the log.
 */
if (config.SENTRY_DSN) {
  Sentry.init({
    dsn: config.SENTRY_DSN,
    environment: config.SENTRY_ENVIRONMENT,
    // None of the automatic parts, which would send requests, headers and queries.
    defaultIntegrations: false,
    beforeSend: scrub,
  });
}

export function scrub(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  return {
    type: event.type,
    ...(event.event_id ? { event_id: event.event_id } : {}),
    ...(event.timestamp ? { timestamp: event.timestamp } : {}),
    ...(event.environment ? { environment: event.environment } : {}),
    platform: 'node',
    level: 'error',
    tags: event.tags ?? {},
    exception: {
      values: (event.exception?.values ?? []).map((one) => ({
        type: one.type ?? 'Error',
        value: 'See the log',
        ...(one.stacktrace
          ? {
              stacktrace: {
                frames: (one.stacktrace.frames ?? []).map(({ filename, function: name, lineno, colno }) => ({
                  ...(filename ? { filename } : {}),
                  ...(name ? { function: name } : {}),
                  ...(lineno ? { lineno } : {}),
                  ...(colno ? { colno } : {}),
                })),
              },
            }
          : {}),
      })),
    },
  };
}

export function reportError(
  source: Parameters<typeof countError>[0],
  error: unknown,
  context: { requestId?: string | undefined; tenantId?: string | undefined; [key: string]: unknown },
): void {
  logger.error({ err: error, source, ...context }, 'unexpected error');
  countError(source);
  if (config.SENTRY_DSN) {
    Sentry.captureException(error, { tags: { source, requestId: context.requestId ?? '', tenantId: context.tenantId ?? '' } });
  }
}
export const flushErrors = () => (config.SENTRY_DSN ? Sentry.close(2000) : Promise.resolve(true));
