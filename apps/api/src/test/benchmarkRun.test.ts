import { describe, expect, it } from 'vitest';
import { errorRate, missedTargets, percentile, runLoad, type LoadResult } from './benchmarkRun.js';
import { leftoverRows, seededRandom, type TableCounts } from './benchmarkSeed.js';

function result(timings: number[], failed: number): LoadResult {
  return {
    label: 'Bookings',
    clients: 1,
    timings,
    outcomes: timings.map((_, index) => ({ ok: index >= failed, status: 201 })),
    elapsedMs: 1_000,
  };
}

describe('percentile', () => {
  const hundred = Array.from({ length: 100 }, (_, index) => index + 1);

  it('takes the value at or above the fraction, nearest rank', () => {
    expect(percentile(hundred, 0.5)).toBe(50);
    expect(percentile(hundred, 0.95)).toBe(95);
    expect(percentile(hundred, 0.99)).toBe(99);
  });

  it('is the only value for one timing', () => {
    expect(percentile([7], 0.95)).toBe(7);
  });

  it('is NaN with no timings, so no target can be met by measuring nothing', () => {
    expect(percentile([], 0.95)).toBeNaN();
    expect(missedTargets(result([], 0), 500)).toHaveLength(1);
  });
});

describe('runLoad', () => {
  it('sends every request once, with no more than `clients` in flight', async () => {
    let inFlight = 0;
    let most = 0;
    const seen: number[] = [];
    const load = await runLoad('Test', 3, 10, async (index) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      seen.push(index);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return { ok: true, status: 200 };
    });

    expect(seen.toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(most).toBe(3);
    expect(load.timings).toHaveLength(10);
    expect(load.timings).toEqual(load.timings.toSorted((a, b) => a - b));
  });

  it('counts a request that throws as failed, with its reason', async () => {
    const load = await runLoad('Test', 2, 4, (index) =>
      index === 1
        ? Promise.reject(new Error('socket hang up'))
        : Promise.resolve({ ok: true, status: 200 }),
    );

    expect(errorRate(load)).toBe(0.25);
    expect(load.outcomes.find((outcome) => !outcome.ok)).toEqual({
      ok: false,
      status: 0,
      problem: 'Error: socket hang up',
    });
  });
});

describe('missedTargets', () => {
  const fast = Array.from({ length: 100 }, () => 10);

  it('passes under both targets', () => {
    expect(missedTargets(result(fast, 0), 500)).toEqual([]);
  });

  it('misses at p95 equal to the target, which must be under it', () => {
    const timings = [
      ...Array.from({ length: 94 }, () => 10),
      ...Array.from({ length: 6 }, () => 500),
    ];
    expect(missedTargets(result(timings, 0), 500)).toEqual([
      'Bookings: p95 500.0 ms misses the 500 ms target',
    ]);
  });

  it('misses at 1% errors and passes just under', () => {
    expect(missedTargets(result(fast, 1), 500)).toEqual([
      'Bookings: 1.00% errors misses the 1% target',
    ]);
    const many = Array.from({ length: 101 }, () => 10);
    expect(missedTargets(result(many, 1), 500)).toEqual([]);
  });
});

describe('leftoverRows', () => {
  const counts: TableCounts = {
    users: 3,
    providers: 0,
    provider_crop_support: 0,
    bookings: 0,
    booking_events: 0,
    delivery_requests: 0,
    action_tokens: 0,
    notifications: 0,
    search_logs: 0,
  };

  it('names each table whose count changed', () => {
    expect(leftoverRows(counts, { ...counts, users: 4, bookings: 2 })).toEqual([
      'users 3 → 4',
      'bookings 0 → 2',
    ]);
    expect(leftoverRows(counts, counts)).toEqual([]);
  });
});

describe('seededRandom', () => {
  it('repeats its sequence for the same seed', () => {
    const first = seededRandom(23);
    const second = seededRandom(23);
    expect(Array.from({ length: 5 }, first.next)).toEqual(Array.from({ length: 5 }, second.next));
  });
});
