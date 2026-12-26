import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['src/server.ts', 'src/worker.ts', 'src/load-tax-rules.ts', 'src/load-payroll-rules.ts', 'src/load-plans.ts', 'src/admin.ts', 'src/operator.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  // Our own code is bundled; installed packages stay in node_modules.
  packages: 'external',
  alias: { '@erp/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) },
});
