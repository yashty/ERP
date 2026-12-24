import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { AggregationType, InstrumentType, MeterProvider } from '@opentelemetry/sdk-metrics';
import { config } from './config.ts';

/**
 * Numbers for the operators, never about a company or a person. They are served on a port of their own,
 * METRICS_PORT, which must not be reachable from the internet.
 */
export const exporter = new PrometheusExporter({ port: config.METRICS_PORT, preventServerStart: true });
const provider = new MeterProvider({
  readers: [exporter],
  views: [
    {
      instrumentType: InstrumentType.HISTOGRAM,
      aggregation: {
        type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
        options: { boundaries: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 60, 300] },
      },
    },
  ],
});
const meter = provider.getMeter('erp');

const requests = meter.createHistogram('erp_http_request_seconds', { description: 'Time to answer a request' });
const jobs = meter.createHistogram('erp_job_seconds', { description: 'Time to run a job once' });
const errors = meter.createCounter('erp_errors', { description: 'Errors nobody expected' });

/** `route` is the pattern, such as /companies/{companyId}/invoices, so there are few of them. */
export const countRequest = (route: string, method: string, status: number, ms: number) =>
  requests.record(ms / 1000, { route, method, status: String(status) });
export const countJob = (outcome: 'done' | 'skipped' | 'retry' | 'failed', ms: number) => jobs.record(ms / 1000, { outcome });
export const countError = (source: 'api' | 'job' | 'browser' | 'console') => errors.add(1, { source });

/** Asked each time the numbers are read. */
export function watchOutbox(read: () => Promise<{ oldestSeconds: number; failed: number }>): void {
  const oldest = meter.createObservableGauge('erp_outbox_oldest_seconds', { description: 'Age of the oldest job still to do' });
  const failed = meter.createObservableGauge('erp_jobs_failed', { description: 'Jobs that gave up and need a person' });
  meter.addBatchObservableCallback(
    async (result) => {
      const now = await read();
      result.observe(oldest, now.oldestSeconds);
      result.observe(failed, now.failed);
    },
    [oldest, failed],
  );
}

export async function startMetrics(): Promise<void> {
  if (config.METRICS_PORT) await exporter.startServer();
}
export const stopMetrics = () => provider.shutdown();
