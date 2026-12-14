import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'web/dist/**',
      'server/dist/**',
      'build/**',
      'coverage/**',
      'model-cache/**',
      'reports/**',
      '.vite/**'
    ]
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.jsx'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true
        }
      }
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-console': 'off',
      'no-control-regex': 'warn',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-undef': 'warn',
      'no-unsafe-finally': 'warn',
      'no-useless-assignment': 'warn',
      'preserve-caught-error': 'warn',
      'no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        varsIgnorePattern: '^_'
      }]
    }
  }
];
