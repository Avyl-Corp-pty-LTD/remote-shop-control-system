import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-e2e/**',
      '**/node_modules/**',
      'pnpm-lock.yaml',
      'supabase/.temp/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['error', { allowConstantExport: true }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['docs/evidence/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['packages/domain/**/*.{ts,tsx}', 'packages/sync-contracts/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'react',
                'react/**',
                'react-dom',
                'react-dom/**',
                'dexie',
                'dexie/**',
                '@supabase/supabase-js',
                '@supabase/supabase-js/**',
                '@avyl/web',
                '@avyl/web/**',
                'apps/web',
                'apps/web/**',
                '**/apps/web/**',
              ],
              message: 'Shared packages must not depend on UI, browser, or infrastructure code.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'Shared packages must not use browser globals.' },
        { name: 'document', message: 'Shared packages must not use browser globals.' },
        { name: 'navigator', message: 'Shared packages must not use browser globals.' },
        { name: 'localStorage', message: 'Shared packages must not use browser globals.' },
        { name: 'sessionStorage', message: 'Shared packages must not use browser globals.' },
        { name: 'indexedDB', message: 'Shared packages must not use browser globals.' },
        { name: 'caches', message: 'Shared packages must not use browser globals.' },
      ],
    },
  },
);
