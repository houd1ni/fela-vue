import ts from 'typescript-eslint'

export default [
  ...ts.configs.recommended,
  {
    rules: {
      'quotes': ['error', 'single'],
      'no-console': 'warn',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      'prefer-const': 'off',
      '@typescript-eslint/no-this-alias': 'off'
    }
  }
]
