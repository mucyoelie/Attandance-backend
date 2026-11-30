import { afterEach, describe, expect, it, vi } from 'vitest';

const originalEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  JWT_SECRET: process.env.JWT_SECRET,
  NODE_ENV: process.env.NODE_ENV,
};

afterEach(() => {
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.resetModules();
});

describe('production environment configuration', () => {
  it('requires explicit database and JWT settings', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = '';
    process.env.JWT_SECRET = '';

    await expect(import('../src/config/env')).rejects.toThrow(
      'Missing required environment variable: JWT_SECRET',
    );
  });

  it('rejects short JWT signing secrets', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = 'file:/var/data/attendease.db';
    process.env.JWT_SECRET = 'short';

    await expect(import('../src/config/env')).rejects.toThrow(
      'JWT_SECRET must be at least 32 characters in production',
    );
  });
});
