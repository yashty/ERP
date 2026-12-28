/** Module boundaries from docs/design/01-modules.md. */
const allowed = {
  identity: [],
  masters: ['identity'],
  accounting: ['identity', 'masters'],
  inventory: ['identity', 'masters', 'accounting'],
  tax: ['identity', 'masters', 'accounting'],
  procurement: ['identity', 'masters', 'accounting', 'inventory', 'tax', 'production'],
  sales: ['identity', 'masters', 'accounting', 'inventory', 'tax'],
  direct: ['identity', 'masters', 'accounting', 'inventory', 'procurement', 'sales'],
  production: ['identity', 'masters', 'accounting', 'inventory', 'tax'],
  reporting: ['identity', 'masters', 'accounting', 'inventory', 'procurement', 'production', 'sales', 'tax'],
  payroll: ['identity', 'masters', 'accounting', 'reporting'],
  billing: ['identity'],
  files: ['identity'],
  settings: ['identity'],
};
const modules = Object.keys(allowed);

module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: { pathNot: '/generated/' }, to: { circular: true } },
    {
      name: 'public-interface-only',
      comment: 'Import another module through its index.ts',
      severity: 'error',
      from: { path: '^apps/api/src/modules/([^/]+)/' },
      to: {
        path: '^apps/api/src/modules/[^/]+/',
        pathNot: ['^apps/api/src/modules/$1/', '^apps/api/src/modules/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'entry-points-use-public-interface',
      severity: 'error',
      from: { path: '^apps/api/src/[^/]+\\.ts$' },
      to: { path: '^apps/api/src/modules/[^/]+/', pathNot: '/index\\.ts$' },
    },
    {
      name: 'kernel-is-below-modules',
      severity: 'error',
      from: { path: '^apps/api/src/kernel/' },
      to: { path: '^apps/api/src/modules/' },
    },
    {
      name: 'database-client-only-in-kernel',
      comment: 'Use withTenant() or withUser(), which set the row-level security context',
      severity: 'error',
      from: { path: '^apps/api/src/modules/' },
      to: { path: ['generated/prisma/client', 'node_modules/pg/'] },
    },
    ...modules.map((name) => ({
      name: `allowed-dependencies-of-${name}`,
      severity: 'error',
      from: { path: `^apps/api/src/modules/${name}/` },
      to: {
        path: '^apps/api/src/modules/',
        pathNot: [name, ...allowed[name]].map((m) => `^apps/api/src/modules/${m}/`),
      },
    })),
    {
      name: 'declare-every-module',
      comment: 'Add new modules to the list at the top of this file',
      severity: 'error',
      from: {},
      to: { path: '^apps/api/src/modules/', pathNot: modules.map((m) => `^apps/api/src/modules/${m}/`) },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'apps/api/tsconfig.json' },
    enhancedResolveOptions: { extensions: ['.ts', '.js'], conditionNames: ['import', 'node', 'default'], exportsFields: ['exports'] },
  },
};
