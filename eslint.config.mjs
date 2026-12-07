import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/generated/**', '**/coverage/**', '.local/**', 'apps/android/android/**/build/**'] },
  ...tseslint.configs.recommended,
);
