import type { CapacityUnit } from '@coldlink/shared';
import { sql } from 'kysely';
import type { Database } from '../db/client.js';
import { deleteCommittedRows } from './bookings.js';
import {
  categoryIdsBySlug,
  eastOf,
  insertOccupancy,
  insertSearchProvider,
  insertTestUser,
  northOf,
  type Point,
} from './search.js';

// The 500 providers both benchmarks run against (PRD 7.3), committed to TEST_DATABASE_URL so the
// server's own connections see them, and deleted again by cleanUp.

export const PROVIDERS = 500;
export const BOOKINGS_PER_PROVIDER = 3;
// Every provider is within the default radius of the centre, so a search there runs the
// availability check for every one that passes the cheap filters: the worst case for 500.
export const SPREAD_KM = 20;
export const CENTRE: Point = { lat: -1, lng: -1 };
const NAME = 'Benchmark provider';

export interface SeededRandom {
  next: () => number;
  pick: <T>(items: readonly T[]) => T;
  between: (min: number, max: number) => number;
}

/** A fixed sequence for a seed, so every run measures the same providers and requests. */
export function seededRandom(seed: number): SeededRandom {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  return {
    next,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
    between: (min: number, max: number) => min + next() * (max - min),
  };
}

export function scatter(random: SeededRandom, centre: Point, km: number): Point {
  return eastOf(northOf(centre, random.between(-km, km)), random.between(-km, km));
}

export interface BenchmarkProvider {
  id: string;
  location: Point;
  categoryIds: string[];
  capacityTotal: number;
  capacityUnit: CapacityUnit;
  bookable: boolean;
}

export interface BenchmarkCrop {
  id: string;
  categoryId: string;
}

export interface Seeded {
  ownerId: string;
  /** Holds the occupancy bookings. */
  farmerId: string;
  /** Farmers the benchmark signs in as. */
  farmerIds: string[];
  providers: BenchmarkProvider[];
  crops: BenchmarkCrop[];
}

/**
 * 500 providers around CENTRE, each with existing confirmed bookings in January 2027, and `farmers`
 * farmers for the benchmark to sign in as.
 */
export async function seedProviders(
  db: Database,
  random: SeededRandom,
  farmers: number,
): Promise<Seeded> {
  return db.transaction().execute(async (trx) => {
    const ownerId = await insertTestUser(trx, 'provider');
    const farmerId = await insertTestUser(trx, 'farmer');
    const farmerIds: string[] = [];
    for (let index = 0; index < farmers; index += 1) {
      farmerIds.push(await insertTestUser(trx, 'farmer'));
    }
    const categoryIds = [...(await categoryIdsBySlug(trx)).values()];
    const crops = await trx.selectFrom('crops').select(['id', 'category_id']).execute();
    const units: CapacityUnit[] = ['crates', 'crates', 'crates', 'kg', 'sqm'];
    const providers: BenchmarkProvider[] = [];
    for (let index = 0; index < PROVIDERS; index += 1) {
      const capacityUnit = random.pick(units);
      const capacityTotal = Math.round(random.between(50, 500));
      const location = scatter(random, CENTRE, SPREAD_KM);
      const providerCategoryIds = [
        ...new Set([random.pick(categoryIds), random.pick(categoryIds), random.pick(categoryIds)]),
      ];
      const approved = random.next() < 0.9;
      const accepting = random.next() < 0.9;
      const id = await insertSearchProvider(trx, {
        ownerId,
        displayName: `${NAME} ${index + 1}`,
        location,
        categoryIds: providerCategoryIds,
        capacityTotal,
        capacityUnit,
        pricePerUnitPerDayKobo: Math.round(random.between(20_000, 300_000)),
        verificationStatus: approved ? 'approved' : 'pending',
        isAcceptingBookings: accepting,
        avgRating: Math.round(random.between(0, 5) * 100) / 100,
      });
      providers.push({
        id,
        location,
        categoryIds: providerCategoryIds,
        capacityTotal,
        capacityUnit,
        bookable: approved && accepting,
      });
      for (let booking = 0; booking < BOOKINGS_PER_PROVIDER; booking += 1) {
        const day = Math.floor(random.between(0, 28));
        await insertOccupancy(trx, {
          providerId: id,
          farmerId,
          cropId: random.pick(crops).id,
          quantity: Math.max(1, Math.round(capacityTotal * random.between(0.05, 0.3))),
          capacityUnit,
          startDate: `2027-01-${String(1 + day).padStart(2, '0')}`,
          days: Math.ceil(random.between(1, 14)),
        });
      }
    }
    return {
      ownerId,
      farmerId,
      farmerIds,
      providers,
      crops: crops.map((crop) => ({ id: crop.id, categoryId: crop.category_id })),
    };
  });
}

/** Fresh statistics, as autovacuum would give a long-lived database. */
export async function analyzeSeed(db: Database): Promise<void> {
  await sql`analyze public.providers, public.bookings, public.provider_crop_support`.execute(db);
}

/**
 * Deletes every row the seed and the benchmarks made: the owner's providers with every booking at
 * them, the bookings' events and deliveries, the users, and the searches logged around CENTRE.
 * Delivery requests point at their booking without a foreign key, so they go first, explicitly.
 */
export async function cleanUp(db: Database, seeded: Seeded): Promise<void> {
  const providerIds = (
    await db
      .selectFrom('providers')
      .select('id')
      .where('owner_user_id', '=', seeded.ownerId)
      .execute()
  ).map((provider) => provider.id);
  await db.transaction().execute(async (trx) => {
    const bookingIds = trx
      .selectFrom('bookings')
      .select('id')
      .where('provider_id', 'in', providerIds);
    const deliveryIds = trx
      .selectFrom('delivery_requests')
      .select('id')
      .where('context_id', 'in', bookingIds);
    await trx.deleteFrom('action_tokens').where('subject_id', 'in', deliveryIds).execute();
    await trx.deleteFrom('delivery_requests').where('context_id', 'in', bookingIds).execute();
    await trx
      .deleteFrom('search_logs')
      .where('lat', '>=', CENTRE.lat - 2)
      .where('lat', '<=', CENTRE.lat + 2)
      .where('lng', '>=', CENTRE.lng - 2)
      .where('lng', '<=', CENTRE.lng + 2)
      .execute();
  });
  await deleteCommittedRows(db, {
    providerIds,
    userIds: [seeded.ownerId, seeded.farmerId, ...seeded.farmerIds],
  });
}

// Every table the seed or a benchmarked request writes to.
const TOUCHED_TABLES = [
  'users',
  'providers',
  'provider_crop_support',
  'bookings',
  'booking_events',
  'delivery_requests',
  'action_tokens',
  'notifications',
  'search_logs',
] as const;

export type TableCounts = Record<(typeof TOUCHED_TABLES)[number], number>;

export async function tableCounts(db: Database): Promise<TableCounts> {
  const counts: Partial<TableCounts> = {};
  for (const table of TOUCHED_TABLES) {
    const { count } = await db
      .selectFrom(table)
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();
    counts[table] = Number(count);
  }
  return counts as TableCounts;
}

/** The tables whose row count differs, as "table before → after". */
export function leftoverRows(before: TableCounts, after: TableCounts): string[] {
  return Object.entries(before)
    .filter(([table, count]) => after[table as keyof TableCounts] !== count)
    .map(([table, count]) => `${table} ${count} → ${after[table as keyof TableCounts]}`);
}
