import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/test-results/', '**/playwright-report/', '**/dist/', '**/.next/', '**/generated/', '**/next-env.d.ts', '.claude/'] },
  js.configs.recommended,
  {
    files: ['apps/web/public/sw.js'],
    languageOptions: { globals: { self: 'readonly', caches: 'readonly', fetch: 'readonly', Response: 'readonly', URL: 'readonly', AbortSignal: 'readonly' } },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["vitest.config.ts"] }, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false, attributes: false } }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Money must never pass through floating point: use Money from @erp/shared.
      'no-restricted-globals': ['error', { name: 'parseFloat', message: 'Use Money or decimal() from @erp/shared.' }],
      'no-restricted-properties': ['error', { object: 'Number', property: 'parseFloat', message: 'Use Money or decimal() from @erp/shared.' }],
    },
  },
  { files: ['apps/web/**/*.tsx'], extends: [reactHooks.configs.flat.recommended] },
  { files: ['**/*.{js,cjs,mjs}'], languageOptions: { globals: { module: 'writable', URL: 'readonly', process: 'readonly', console: 'readonly' } } },
);
