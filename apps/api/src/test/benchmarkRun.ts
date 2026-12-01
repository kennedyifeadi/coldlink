import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { sql } from 'kysely';
import { createApp } from '../app.js';
import { createDatabase, POOL_MAX, type Database } from '../db/client.js';
import { apiRoutes } from '../routes/index.js';
import {
  analyzeSeed,
  cleanUp,
  leftoverRows,
  seedProviders,
  seededRandom,
  tableCounts,
  type Seeded,
  type SeededRandom,
} from './benchmarkSeed.js';
import { captureLogs, testConfig } from './helpers.js';
import { fakePhotoStorage } from './storage.js';
import { requireTestDatabaseUrl } from './testDatabase.js';

// Timing and the run around it for the benchmarks (PRD 11). They seed TEST_DATABASE_URL only, which
// must be a throwaway database on localhost (decision 47), never dev.

/** PRD 11: API errors under 1% of requests. */
export const MAX_ERROR_RATE = 0.01;
// A request still waiting after this is counted as failed, so a stuck lock fails the run.
const REQUEST_TIMEOUT_MS = 30_000;
// The seed's bookings sit in January 2027, so the server's clock is fixed before them.
const BENCHMARK_NOW = new Date('2027-01-01T08:00:00Z');
export const BENCHMARK_TODAY = '2027-01-01';

export interface Outcome {
  ok: boolean;
  status: number;
  /** Why a request that was not ok failed. */
  problem?: string;
}

export interface LoadResult {
  label: string;
  clients: number;
  /** Each request's time, fastest first. */
  timings: number[];
  outcomes: Outcome[];
  elapsedMs: number;
}

export function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? NaN;
}

export function errorRate(result: LoadResult): number {
  const failed = result.outcomes.filter((outcome) => !outcome.ok).length;
  return result.outcomes.length === 0 ? 0 : failed / result.outcomes.length;
}

/**
 * Sends `requests` requests from `clients` clients at once, each sending its next request as soon
 * as its last one is answered, and times each one from send to parsed body.
 */
export async function runLoad(
  label: string,
  clients: number,
  requests: number,
  send: (index: number, client: number) => Promise<Outcome>,
): Promise<LoadResult> {
  const timings: number[] = [];
  const outcomes: Outcome[] = [];
  let nextIndex = 0;
  async function client(id: number) {
    while (nextIndex < requests) {
      const index = nextIndex;
      nextIndex += 1;
      const started = performance.now();
      const outcome = await send(index, id).catch((error: unknown): Outcome => ({
        ok: false,
        status: 0,
        problem: String(error),
      }));
      timings.push(performance.now() - started);
      outcomes.push(outcome);
    }
  }
  const started = performance.now();
  await Promise.all(Array.from({ length: clients }, (_, id) => client(id)));
  const elapsedMs = performance.now() - started;
  return { label, clients, timings: timings.toSorted((a, b) => a - b), outcomes, elapsedMs };
}

const ms = (value: number) => `${value.toFixed(1)} ms`;

export function describeResult(result: LoadResult): string {
  const { timings, outcomes, elapsedMs } = result;
  const failed = outcomes.filter((outcome) => !outcome.ok);
  const lines = [
    `${result.label}: ${outcomes.length} requests from ${result.clients} at once`,
    `  p50 ${ms(percentile(timings, 0.5))}, p95 ${ms(percentile(timings, 0.95))}, ` +
      `p99 ${ms(percentile(timings, 0.99))}, max ${ms(timings.at(-1) ?? NaN)}`,
    `  errors ${failed.length} (${(errorRate(result) * 100).toFixed(2)}%), ` +
      `${((outcomes.length / elapsedMs) * 1000).toFixed(1)} requests/s`,
  ];
  for (const problem of new Set(failed.map((outcome) => `${outcome.status} ${outcome.problem}`))) {
    lines.push(`  failed: ${problem}`);
  }
  return lines.join('\n');
}

/** Why the result misses PRD 11, or nothing when it meets it. */
export function missedTargets(result: LoadResult, p95TargetMs: number): string[] {
  const misses: string[] = [];
  const p95 = percentile(result.timings, 0.95);
  if (!(p95 < p95TargetMs)) {
    misses.push(`${result.label}: p95 ${ms(p95)} misses the ${p95TargetMs} ms target`);
  }
  const rate = errorRate(result);
  if (!(rate < MAX_ERROR_RATE)) {
    misses.push(`${result.label}: ${(rate * 100).toFixed(2)}% errors misses the 1% target`);
  }
  return misses;
}

export async function postJson(url: string, body: unknown, authorization?: string) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authorization === undefined ? {} : { Authorization: authorization }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

async function describeEnvironment(db: Database): Promise<void> {
  const { rows } = await sql<{ version: string }>`select version()`.execute(db);
  const [cpu] = cpus();
  console.log(
    [
      `Runner: ${cpus().length} × ${cpu?.model ?? 'unknown CPU'}, Node ${process.version}`,
      `Database: ${rows[0]?.version ?? 'unknown'}, pool of ${POOL_MAX}`,
    ].join('\n'),
  );
}

export interface BenchmarkContext {
  db: Database;
  seeded: Seeded;
  random: SeededRandom;
  baseUrl: string;
}

/**
 * Seeds the providers and `farmers` farmers to sign in as, serves the API on a free port with the
 * production pool and rate limits (search's raised, as one client sends every search), runs
 * `measure`, and then deletes every row the run made whether or not it passed, failing if any are
 * left. Returns the exit code.
 */
export async function runBenchmark(
  { farmers }: { farmers: number },
  measure: (context: BenchmarkContext) => Promise<string[]>,
): Promise<number> {
  const logs = captureLogs();
  const db = createDatabase(
    { databaseUrl: requireTestDatabaseUrl(), databaseSslRootCert: undefined },
    logs.logger,
  );
  const before = await tableCounts(db);
  let seeded: Seeded | undefined;
  let server: Server | undefined;
  let exitCode = 1;
  try {
    const random = seededRandom(23);
    seeded = await seedProviders(db, random, farmers);
    await analyzeSeed(db);
    await describeEnvironment(db);
    const routes = apiRoutes({
      db,
      config: testConfig,
      logger: logs.logger,
      storage: fakePhotoStorage().storage,
      searchIpLimit: { windowMs: 60_000, limit: 1_000_000 },
      now: () => BENCHMARK_NOW,
    });
    server = createApp(testConfig, { db, logger: logs.logger, routes }).listen(0);
    const { port } = server.address() as AddressInfo;
    const misses = await measure({ db, seeded, random, baseUrl: `http://127.0.0.1:${port}` });
    for (const miss of misses) console.error(miss);
    exitCode = misses.length === 0 ? 0 : 1;
  } finally {
    server?.close();
    if (seeded !== undefined) await cleanUp(db, seeded);
    const leftovers = leftoverRows(before, await tableCounts(db));
    await db.destroy();
    if (leftovers.length > 0) {
      console.error(`Rows left behind: ${leftovers.join(', ')}`);
      exitCode = 1;
    }
  }
  return exitCode;
}
