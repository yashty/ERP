import { routes } from './app.ts';
import { buildOpenApi } from './kernel/openapi.ts';

process.stdout.write(`${JSON.stringify(buildOpenApi(routes), null, 2)}\n`, () => process.exit(0));
