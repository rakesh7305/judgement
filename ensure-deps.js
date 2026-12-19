'use strict';
// Runs before `npm start` / `npm run dev`: installs dependencies if they are missing,
// so the server starts even if `npm install` was forgotten.
const { execSync } = require('child_process');
const path = require('path');

try {
  require.resolve('ws', { paths: [path.join(__dirname, '..')] });
} catch {
  console.log('Installing dependencies (first run only)...');
  try {
    execSync('npm install', { cwd: path.join(__dirname, '..'), stdio: 'inherit', shell: true });
  } catch {
    console.error('\nCould not install dependencies. Run "npm install" in this folder and try again.');
    process.exit(1);
  }
}
