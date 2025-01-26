import js from '@eslint/js';
import typescript from '@typescript-eslint/eslint-plugin';
import prettier from 'eslint-plugin-prettier/recommended';

export default [
  js.configs.recommended,
  {
    languageOptions: {
      globals: {
        // Add global variables here
      },
      parser: typescript.parser,
      parserOptions: {
        ecmaVersion: 2021,
        sourceType: 'module',
        ecmaFeatures: {
          jsx: true
        },
        project: './tsconfig.json'
      }
    },
    plugins: {
      '@typescript-eslint': typescript,
      prettier: prettier
    },
    rules: {
      // 'prettier/prettier': 'error',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ],
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': 'warn',
      'no-debugger': 'warn'
    },
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  // TypeScript specific overrides
  // {
  //   files: ['**/*.ts', '**/*.tsx'],
  //   rules: {
  //     '@typescript-eslint/no-floating-promises': 'error'
  //   }
  // },
  // JavaScript specific overrides
  {
    files: ['**/*.js'],
    rules: {
      'no-console': 'off'
    }
  },
  // Prettier configuration
  // prettier.configs.recommended,
  // Ignore patterns
  {
    ignores: ['node_modules/', 'dist/', '*.js', '**/dist/', '**/node_modules/']
  }
];