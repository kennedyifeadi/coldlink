// Times POST /search with 500 providers (PRD 7.3, 11: p95 under 500 ms, errors under 1%), one
// request at a time and then from several clients at once, and exits 1 if any level misses. Run
// through `pnpm --filter @coldlink/api bench:search`; runBenchmark seeds and cleans up.
import { searchResponseSchema, type CapacityUnit } from '@coldlink/shared';
import {
  describeResult,
  missedTargets,
  postJson,
  runBenchmark,
  runLoad,
  type BenchmarkContext,
  type LoadResult,
  type Outcome,
} from './benchmarkRun.js';
import { CENTRE, scatter, SPREAD_KM, type SeededRandom } from './benchmarkSeed.js';
import { northOf } from './search.js';

const WARM_UP_REQUESTS = 20;
const MEASURED_REQUESTS = 300;
const CONCURRENT_LEVELS = [10, 25];
const CONCURRENT_REQUESTS = 500;
const P95_TARGET_MS = 500;
// A fifth of the searches start this far away, find nothing within the default radius and are
// retried at the maximum, which takes in all 500: two queries in one request.
const EXPANDED_ORIGIN_KM = 50;
const START_DATE = '2027-01-04';

function searchBodies(random: SeededRandom, cropIds: string[], count: number) {
  return Array.from({ length: count }, (_, index) => {
    const origin =
      index % 5 === 4
        ? northOf(CENTRE, EXPANDED_ORIGIN_KM)
        : scatter(random, CENTRE, SPREAD_KM / 2);
    return {
      ...origin,
      crop_id: random.pick(cropIds),
      quantity: Math.round(random.between(5, 60)),
      capacity_unit: random.pick<CapacityUnit>(['crates', 'crates', 'kg', 'sqm']),
      days: Math.ceil(random.between(3, 30)),
      start_date: START_DATE,
    };
  });
}

async function measure({ random, seeded, baseUrl }: BenchmarkContext): Promise<string[]> {
  const cropIds = seeded.crops.map((crop) => crop.id);
  const counts: number[] = [];

  // Bodies are drawn before each phase, so concurrent phases send the same ones on every run.
  async function searchAll(label: string, clients: number, requests: number) {
    const bodies = searchBodies(random, cropIds, requests);
    return runLoad(label, clients, requests, async (index): Promise<Outcome> => {
      const { status, body } = await postJson(`${baseUrl}/api/v1/search`, bodies[index]);
      const parsed = searchResponseSchema.safeParse(body);
      if (status !== 200 || !parsed.success) {
        return { ok: false, status, problem: JSON.stringify(body).slice(0, 200) };
      }
      counts.push(parsed.data.data.length);
      return { ok: true, status };
    });
  }

  await searchAll('Warm-up', 1, WARM_UP_REQUESTS);
  counts.length = 0;
  const results: LoadResult[] = [await searchAll('Searches', 1, MEASURED_REQUESTS)];
  for (const clients of CONCURRENT_LEVELS) {
    results.push(await searchAll('Searches', clients, CONCURRENT_REQUESTS));
  }

  for (const result of results) console.log(describeResult(result));
  const mean = counts.reduce((sum, count) => sum + count, 0) / counts.length;
  console.log(`Results per search: mean ${mean.toFixed(1)}, max ${Math.max(...counts)}`);
  return results.flatMap((result) => missedTargets(result, P95_TARGET_MS));
}

process.exitCode = await runBenchmark({ farmers: 0 }, measure);
