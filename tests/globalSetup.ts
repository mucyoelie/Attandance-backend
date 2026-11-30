import { execSync } from 'node:child_process';

/** Creates a clean SQLite database for the test run. */
export default function setup() {
  execSync('npx prisma db push --skip-generate --force-reset', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: 'file:./test.db' },
  });
}
