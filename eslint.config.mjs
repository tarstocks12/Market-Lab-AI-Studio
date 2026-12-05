import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', '.history-cache/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
