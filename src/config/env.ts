import dotenv from 'dotenv';
import path from 'path';

if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? (nodeEnv === 'production' ? undefined : fallback);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const rawPort = Number(process.env.PORT ?? 4000);
const jwtSecret = required('JWT_SECRET', 'dev-only-secret');

if (nodeEnv === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}

export const env = {
  nodeEnv,
  host: process.env.HOST?.trim() || '0.0.0.0',
  port: Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 4000,
  databaseUrl: required('DATABASE_URL', 'file:./dev.db'),
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '12h',
  corsOrigins: (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  exposeResetToken: process.env.EXPOSE_RESET_TOKEN === 'true',
};

export const isProduction = env.nodeEnv === 'production';
