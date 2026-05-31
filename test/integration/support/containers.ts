import { execFileSync } from 'child_process';
import * as path from 'path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const PRISMA_BIN = path.join(REPO_ROOT, 'node_modules/.bin/prisma');

export interface TestInfra {
  databaseUrl: string;
  redisUrl: string;
  stop(): Promise<void>;
}

/**
 * Spins up throwaway Postgres + Redis containers for an integration run and
 * applies the Prisma schema to the fresh database. The returned URLs are wired
 * into process.env by the caller *before* the Nest app boots, so the real
 * RedisService / PrismaService connect to these containers.
 *
 * Requires Docker. Skipped automatically by callers when Docker is absent
 * (see `describeIntegration`).
 */
export async function startInfra(): Promise<TestInfra> {
  const [pg, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new RedisContainer('redis:7-alpine').start(),
  ]);

  const databaseUrl = pg.getConnectionUri();
  const redisUrl = redis.getConnectionUrl();

  // Apply migrations to the empty container DB. Uses the locally pinned Prisma
  // (v6) binary — `npx prisma` would resolve a newer major with a different
  // schema dialect.
  execFileSync(PRISMA_BIN, ['migrate', 'deploy'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'inherit',
  });

  return {
    databaseUrl,
    redisUrl,
    async stop() {
      await Promise.allSettled([pg.stop(), redis.stop()]);
    },
  };
}

/**
 * True when a Docker daemon looks reachable. Integration specs skip themselves
 * when this is false so a laptop without Docker still gets a green `npm test`
 * (unit) run; CI sets DOCKER_HOST / has the socket and runs them for real.
 */
export function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
