const expo = require('eslint-config-expo/flat');
module.exports = [
  ...expo,
  { ignores: ['ios/**', 'android/**', 'modules/*/android/build/**', 'modules/*/build/**', 'coverage/**', 'dist/**', '.expo/**',
    'modules/dashboard-view/resources/sdk.js'] },
  { rules: { 'no-restricted-imports': ['error', { patterns: ['**/upstream', '**/upstream/**'] }] } },
];
