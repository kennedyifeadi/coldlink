# Performance

Load tests of search and booking creation against PRD 7.3 and 11 (#51). The targets:

- search p95 under 500 ms with 500 providers;
- booking creation (`POST /bookings`) p95 under 1.5 s, excluding payment;
- API errors under 1% of requests.

All three are met at every level measured, on CI's throwaway database. Read the caveats before
taking these as production figures: they are a floor.

## What runs, and how

Two scripts in `apps/api/src/test`, both run by the **API integration** job in
`.github/workflows/ci.yml` on every pull request and push to `main`, after the integration tests:

- `pnpm --filter @coldlink/api bench:search` (`searchBenchmark.ts`) times `POST /search`.
- `pnpm --filter @coldlink/api bench:booking` (`bookingBenchmark.ts`) times `POST /bookings`.

Each uses `TEST_DATABASE_URL` only, which `requireTestDatabaseUrl` holds to localhost (decision 47),
so neither can reach dev or any Supabase project. Each run (`runBenchmark` in `benchmarkRun.ts`):

1. Seeds, from a fixed random seed (`benchmarkSeed.ts`), 500 providers spread within 20 km of one
   point, in crates, kg and sqm, 50 to 500 units each, about 90% approved and 90% accepting
   bookings, with three confirmed bookings each holding 5–30% of the facility somewhere in
   January 2027. The rows are committed, so the server's own connections see them, and analysed.
2. Serves the real app on a free port, with the production pool (`POOL_MAX`, 10 connections) and
   the production rate limits. Only search's per-IP limit is raised, through `apiRoutes`'
   `searchIpLimit`, since one client sends every search; `POST /bookings` has no rate limit. The
   server's clock is fixed at 2027-01-01, before the seeded bookings, so the run never ages out.
3. Sends requests with `fetch` and times each from send to a parsed, schema-checked body. A
   request counts as an error unless it gets the expected status and body: 200 and a valid
   search response, or 201 and a valid booking (with one delivery when it asked for one). A
   request still waiting after 30 s counts as an error too, so a stuck lock fails the run.
4. Deletes every row it made, whether or not the run passed, and fails if the row count of any
   table it writes to differs from before the seed.

Each level runs one after another: 20 warm-up requests (not counted), then 300 one at a time, then
the same work from 10 and from 25 clients at once (500 searches, or 300 bookings, per level). A
client sends its next request as soon as its last one is answered.

**Search:** four in five searches start within 10 km of the centre, so every provider is in the
default radius and the availability check runs for each that passes the cheap filters, the worst
case for 500. One in five starts 50 km away, finds nothing and is retried at the maximum radius:
two queries in one request. The crop, quantity, unit and days vary; a search returns 52 results
on average and at most 105.

**Booking:** 50 seeded farmers, signed in with access tokens signed as the auth routes sign them
(no OTP round trip, as the integration tests), book bookable providers in turn, each with a crop
from a category the facility stores, its unit, 3 to 30 days from 4 to 17 January, and at most 1%
of the facility, so none should be refused for space. Every fourth asks for an inbound delivery
from a point within 10 km, which adds its pricing and a `delivery_requests` insert. No payment is
started: Paystack is out of scope (PRD 11 excludes payment).

**Last space:** a fresh facility of 100 crates has 90 booked; 10, then 25, then 50 farmers ask for
the last 10 at once. Exactly one must get 201 and every other a 409 `conflict` (decision 82's
provider lock), with no 500, and exactly one `payment_pending` booking must be stored. A deadlock
would surface as a 500 (Postgres aborts one side with `40P01`) and a lock that never frees as a
timeout; neither happened.

Every level, the bursts included, fails the job if p95 is at or over its target or errors are 1%
or more. The expected 409s in a burst are not errors. Both benchmarks together add about 30 s to
the job, so they stay in it rather than a separate job.

## Environment

| | |
|---|---|
| Runner | GitHub-hosted `ubuntu-latest`, 4 × AMD EPYC 7763 vCPUs, Node 24.22 |
| Database | `supabase/postgres:17.11.0.006` service container (PostgreSQL 17.11) on the same runner |
| Pool | 10 connections (`POOL_MAX` in `apps/api/src/db/client.ts`), as in production |
| Load | client, API and Postgres share the runner's 4 vCPUs |

## Results

From two CI runs on this branch:
[run 46619938970](https://github.com/kennedyifeadi/coldlink/actions/runs/46619938970) and
[run 46620381117](https://github.com/kennedyifeadi/coldlink/actions/runs/46620381117). Times are in
ms, written as first run / second run.

### Search (`POST /search`), target p95 < 500 ms

| Clients | Requests | p50 | p95 | p99 | Errors | Requests/s |
|---|---|---|---|---|---|---|
| 1 | 300 | 18.0 / 24.1 | 52.6 / 35.4 | 245.0 / 41.4 | 0% / 0% | 39.7 / 45.1 |
| 10 | 500 | 66.5 / 82.7 | 176.2 / 165.5 | 243.1 / 250.2 | 0% / 0% | 128.0 / 106.6 |
| 25 | 500 | 160.5 / 202.1 | 284.5 / 312.8 | 404.5 / 342.8 | 0% / 0% | 138.5 / 117.4 |

### Booking creation (`POST /bookings`), target p95 < 1,500 ms

| Clients | Requests | p50 | p95 | p99 | Errors | Requests/s |
|---|---|---|---|---|---|---|
| 1 | 300 | 6.4 / 8.1 | 13.3 / 10.4 | 147.8 / 12.7 | 0% / 0% | 95.3 / 120.3 |
| 10 | 300 | 32.1 / 38.3 | 127.0 / 58.3 | 161.7 / 178.2 | 0% / 0% | 229.7 / 229.7 |
| 25 | 300 | 83.6 / 86.0 | 208.4 / 98.5 | 234.7 / 107.7 | 0% / 0% | 232.1 / 290.4 |

### Last space at one facility

| Farmers at once | Won | 409 `conflict` | Other | p50 | p95 |
|---|---|---|---|---|---|
| 10 | 1 / 1 | 9 / 9 | 0 / 0 | 19.3 / 25.3 | 27.4 / 34.8 |
| 25 | 1 / 1 | 24 / 24 | 0 / 0 | 40.3 / 53.8 | 59.1 / 76.7 |
| 50 | 1 / 1 | 49 / 49 | 0 / 0 | 74.5 / 91.3 | 114.5 / 144.4 |

### Reading them

- Throughput levels off past 10 clients: about 110–140 searches/s and 230–290 bookings/s on this
  runner. Beyond that, extra clients wait for one of the 10 connections, so latency grows with
  the queue (25 clients ÷ 117 searches/s ≈ 210 ms, the p50 seen). The runner's 4 vCPUs, which the
  client, API and Postgres share, are also near their limit, so this is the runner's ceiling as
  much as the pool's.
- The busiest search level used about 60% of its target; booking creation used under 15%.
- The sequential p99s of the first run (245 ms, 148 ms) are single slow requests that the second
  run does not repeat; shared CI runners are noisy, so compare runs before reading much into one.

## Caveats

- **These figures are a floor.** CI's Postgres runs on the same machine as the API, so a query
  costs no network time. In production the API reaches Supabase over the network, and every
  query adds a round trip: a search makes 3 or 4, a booking about 15 (counting the transaction's
  begin and commit), about a dozen of them while it holds the provider lock. At a 25 ms round
  trip a booking gains roughly 400 ms, still well under 1.5 s, but the lock is held that much
  longer, which slows the last-space queue and lowers each connection's throughput. The race for
  the last space is where this bites first: each refused farmer still takes the lock for about
  four queries, so 50 at once would queue for roughly 50 × 4 × 25 ms ≈ 5 s, near the pool's 5 s
  wait below. That is an estimate, not a measurement; the staging run should check it.
- The pool waits up to 5 s for a free connection (`CONNECTION_TIMEOUT_MS`), then the request
  fails with a 500. At these levels no request came close, but sustained load well beyond 10
  connections' worth of work would turn queueing into errors.
- Client, API and database share one runner, so the client's own work shows up in the times.
- The data is small: 500 providers and about 2,500 bookings. Production's `bookings` table grows
  without bound, and the availability check reads it per provider.
- Everything else on a real request is left out: the phone's network, the web host's `/api/`
  rewrite, TLS, the API host's CPU (the demo runs on Render's free plan), SMS and Paystack.
- Search's per-IP limit is raised for the benchmark; in production a single client is held to
  the default.

## Follow-up

- **Re-measure against staging** once it exists (#3): the same two scripts' load, pointed at the
  staging API and its Supabase project, with the network in the path. That needs a version of
  the runner that seeds and cleans up a hosted staging database, which `requireTestDatabaseUrl`
  rightly refuses today, so it is a change of its own, and it must never point at dev. Check the
  last-space race at 25 and 50 farmers in particular (see the caveats).
