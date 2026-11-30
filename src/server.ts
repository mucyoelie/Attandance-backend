import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './lib/prisma';
import { networkInterfaces } from 'node:os';

const app = createApp();

const server = app.listen(env.port, '0.0.0.0', () => {
  if (env.nodeEnv === 'production') {
    console.log(`AttendEase API listening on port ${env.port}`);
    return;
  }

  console.log(`AttendEase API local URL: http://localhost:${env.port}`);
  const ipv4Addresses = Object.values(networkInterfaces())
    .flatMap((interfaces) => interfaces ?? [])
    .filter((address) => !address.internal && address.family === 'IPv4')
    .map((address) => address.address);

  for (const address of new Set(ipv4Addresses)) {
    console.log(`AttendEase API LAN URL: http://${address}:${env.port}`);
  }
});

const shutdown = async (signal: string) => {
  console.log(`\n${signal} received, shutting down...`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
