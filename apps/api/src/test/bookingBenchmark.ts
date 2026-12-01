// Times POST /bookings against the search benchmark's 500 providers (PRD 11: p95 under 1.5 s
// excluding payment, errors under 1%), one request at a time and then from several farmers at once,
// and has many farmers race for the last space at one facility, where exactly one may win
// (decision 82). Exits 1 if anything misses. Run through `pnpm --filter @coldlink/api
// bench:booking`; runBenchmark seeds and cleans up.
import { addDays, errorResponseSchema, farmerBookingSchema, type UserRole } from '@coldlink/shared';
import { createAccessTokens } from '../auth/tokens.js';
import type { Database } from '../db/client.js';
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
import { CENTRE, scatter, type Seeded, type SeededRandom } from './benchmarkSeed.js';
import { testConfig } from './helpers.js';
import { insertOccupancy, insertSearchProvider } from './search.js';

const WARM_UP_REQUESTS = 20;
const MEASURED_REQUESTS = 300;
const CONCURRENT_LEVELS = [10, 25];
const CONCURRENT_REQUESTS = 300;
const BURST_SIZES = [10, 25, 50];
const FARMERS = Math.max(...CONCURRENT_LEVELS, ...BURST_SIZES);
const P95_TARGET_MS = 1_500;
// Every fourth booking asks for an inbound delivery, which adds its pricing and an insert.
const DELIVERY_EVERY = 4;
const FIRST_START = '2027-01-04';
// Inside every inbound window: the server's today is 2027-01-01 and no booking starts before the 4th.
const DELIVERY_DAY = '2027-01-03';
// About 1,000 bookings are spread over some 400 bookable providers, and each takes at most 1% of
// its facility, so they fit beside the seeded occupancy and none should be refused for space.
const MAX_SHARE_OF_CAPACITY = 0.01;
const BURST_CAPACITY = 100;
const BURST_FREE = 10;

// Signed as the auth routes sign them, so no OTP round trip is needed (as the integration tests).
async function bearers(db: Database, farmerIds: string[]): Promise<string[]> {
  const tokens = createAccessTokens(testConfig.auth.jwtSecret);
  const users = await db
    .selectFrom('users')
    .select(['id', 'coldlink_id', 'roles'])
    .where('id', 'in', farmerIds)
    .execute();
  return Promise.all(
    users.map(
      async (user) =>
        `Bearer ${await tokens.sign({ sub: user.id, cid: user.coldlink_id, roles: user.roles as UserRole[] })}`,
    ),
  );
}

/** Bodies for each bookable provider in turn, with a crop it stores and terms it offers. */
function bookingBodies(random: SeededRandom, seeded: Seeded) {
  const targets = seeded.providers
    .filter((provider) => provider.bookable)
    .map((provider) => ({
      provider,
      crops: seeded.crops.filter((crop) => provider.categoryIds.includes(crop.categoryId)),
    }))
    .filter((target) => target.crops.length > 0);
  let sent = 0;
  return (count: number) =>
    Array.from({ length: count }, () => {
      const { provider, crops } = targets[sent % targets.length] ?? {};
      if (provider === undefined || crops === undefined) throw new Error('No bookable provider');
      sent += 1;
      const quantity = Math.max(
        1,
        Math.floor(provider.capacityTotal * random.between(0, MAX_SHARE_OF_CAPACITY)),
      );
      const body = {
        provider_id: provider.id,
        crop_id: random.pick(crops).id,
        quantity,
        capacity_unit: provider.capacityUnit,
        days: Math.ceil(random.between(3, 30)),
        start_date: addDays(FIRST_START, Math.floor(random.between(0, 14))),
      };
      if (sent % DELIVERY_EVERY !== 0) return body;
      return {
        ...body,
        delivery: {
          address_text: 'Benchmark farm road',
          location: scatter(random, provider.location, 10),
          contact_phone: '+2348006000000',
          load_description: 'Produce for the booking',
          load_quantity: quantity,
          load_unit: provider.capacityUnit,
          scheduled_for: DELIVERY_DAY,
        },
      };
    });
}

function bookingOutcome(status: number, body: unknown, withDelivery: boolean): Outcome {
  const parsed = farmerBookingSchema.safeParse(body);
  const ok =
    status === 201 &&
    parsed.success &&
    (!withDelivery || parsed.data.deliveries.length === 1) &&
    (withDelivery || parsed.data.delivery_fee_kobo === 0);
  return ok ? { ok, status } : { ok, status, problem: JSON.stringify(body).slice(0, 200) };
}

/**
 * `farmers` farmers at once ask for the last 10 crates of a fresh facility. Exactly one gets
 * them; every other must be told 409 `conflict`, which is the expected answer, not an error.
 */
async function raceForLastSpace(
  { db, seeded, baseUrl }: BenchmarkContext,
  auths: string[],
  farmers: number,
): Promise<{ result: LoadResult; misses: string[] }> {
  const crop = seeded.crops[0];
  if (crop === undefined) throw new Error('No crops seeded');
  const providerId = await insertSearchProvider(db, {
    ownerId: seeded.ownerId,
    displayName: `Benchmark last space ${farmers}`,
    location: CENTRE,
    categoryIds: [crop.categoryId],
    capacityTotal: BURST_CAPACITY,
    capacityUnit: 'crates',
  });
  await insertOccupancy(db, {
    providerId,
    farmerId: seeded.farmerId,
    cropId: crop.id,
    quantity: BURST_CAPACITY - BURST_FREE,
    startDate: FIRST_START,
    days: 14,
  });
  const body = {
    provider_id: providerId,
    crop_id: crop.id,
    quantity: BURST_FREE,
    capacity_unit: 'crates',
    days: 14,
    start_date: FIRST_START,
  };
  const label = `Last space, ${farmers} farmers`;
  const result = await runLoad(label, farmers, farmers, async (index) => {
    const response = await postJson(`${baseUrl}/api/v1/bookings`, body, auths[index]);
    if (response.status === 201) return bookingOutcome(response.status, response.body, false);
    const refused = errorResponseSchema.safeParse(response.body);
    const ok = response.status === 409 && refused.data?.error.code === 'conflict';
    return {
      ok,
      status: response.status,
      ...(ok ? {} : { problem: JSON.stringify(response.body).slice(0, 200) }),
    };
  });
  const won = result.outcomes.filter((outcome) => outcome.status === 201).length;
  const booked = await db
    .selectFrom('bookings')
    .select('id')
    .where('provider_id', '=', providerId)
    .where('status', '=', 'payment_pending')
    .execute();
  const misses = missedTargets(result, P95_TARGET_MS);
  if (won !== 1 || booked.length !== 1) {
    misses.push(`${label}: ${won} won and ${booked.length} were booked, not exactly 1`);
  }
  return { result, misses };
}

async function measure(context: BenchmarkContext): Promise<string[]> {
  const { db, seeded, random, baseUrl } = context;
  const auths = await bearers(db, seeded.farmerIds);
  const nextBodies = bookingBodies(random, seeded);

  // Bodies are drawn before each phase, so concurrent phases send the same ones on every run.
  async function bookAll(label: string, clients: number, requests: number) {
    const bodies = nextBodies(requests);
    return runLoad(label, clients, requests, async (index, client) => {
      const body = bodies[index];
      const response = await postJson(`${baseUrl}/api/v1/bookings`, body, auths[client]);
      return bookingOutcome(
        response.status,
        response.body,
        body !== undefined && 'delivery' in body,
      );
    });
  }

  await bookAll('Warm-up', 1, WARM_UP_REQUESTS);
  const results: LoadResult[] = [await bookAll('Bookings', 1, MEASURED_REQUESTS)];
  for (const clients of CONCURRENT_LEVELS) {
    results.push(await bookAll('Bookings', clients, CONCURRENT_REQUESTS));
  }
  const misses = results.flatMap((result) => missedTargets(result, P95_TARGET_MS));
  for (const farmers of BURST_SIZES) {
    const race = await raceForLastSpace(context, auths, farmers);
    results.push(race.result);
    misses.push(...race.misses);
  }

  for (const result of results) console.log(describeResult(result));
  return misses;
}

process.exitCode = await runBenchmark({ farmers: FARMERS }, measure);
