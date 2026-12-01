import {
  cancelledBookingSchema,
  errorResponseSchema,
  farmerBookingSchema,
  farmerBookingsResponseSchema,
  initializedPaymentSchema,
  type BookingStatus,
  type UserRole,
} from '@coldlink/shared';
import { sql } from 'kysely';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createAccessTokens } from '../auth/tokens.js';
import { createBackgroundTasks } from '../backgroundTasks.js';
import {
  runAfterCommitHooks,
  transitionBooking,
  type BookingActor,
} from '../bookings/transition.js';
import { createBookingServices } from '../services.js';
import { captureLogs, testConfig } from '../test/helpers.js';
import { noTestDatabase, useTestTransaction } from '../test/integration.js';
import { fakeSmsProvider } from '../test/notifications.js';
import { chargeSuccessEvent, fakePaymentGateway, signWebhook } from '../test/payments.js';
import {
  categoryIdsBySlug,
  cropIdByName,
  insertSearchProvider,
  insertTestUser,
  setConfig,
} from '../test/search.js';
import { fakePhotoStorage } from '../test/storage.js';
import { apiRoutes } from './index.js';

// 09:00 in Lagos on 10 November 2026.
const NOW = new Date('2026-11-10T08:00:00Z');
const START = '2026-11-20';
const END = '2026-11-27';
// 10 crates × 7 days × ₦500 = ₦35,000, 30% of it paid online, no service fee.
const DEPOSIT = 1_050_000;
// An unusual price, so a response that leaks it is easy to spot.
const PRESALE = { unit_price_kobo: 731_300, quantity: 40, unit: 'basket' };

const FACILITY = { lat: 7.4, lng: 3.9 };
const pickup = {
  address_text: 'Akinyele farm road, by the blue gate',
  location: { lat: 7.5, lng: 3.9 },
  contact_phone: '0800 912 3456',
  load_description: 'Tomatoes in crates',
  load_quantity: 5,
  load_unit: 'crates',
  scheduled_for: '2026-11-18',
};

const tokens = createAccessTokens(testConfig.auth.jwtSecret);

describe.skipIf(noTestDatabase)('presale listings against Postgres', () => {
  const db = useTestTransaction();
  let farmerId: string;
  let otherFarmerId: string;
  let ownerId: string;
  let providerId: string;
  let tomatoesId: string;

  beforeEach(async () => {
    for (const [key, value] of Object.entries({
      deposit_percent: 0.3,
      commission_rate: 0.075,
      service_fee_kobo: 0,
      require_provider_approval: true,
      provider_response_minutes: 120,
      payment_hold_minutes: 30,
      delivery_base_fee_kobo: 100_000,
      delivery_per_km_kobo: 10_000,
      delivery_min_fee_kobo: 100_000,
      delivery_partner_share: 0.8,
      road_distance_factor: 1.3,
    })) {
      await setConfig(db(), key, value);
    }
    farmerId = await insertTestUser(db(), 'farmer');
    otherFarmerId = await insertTestUser(db(), 'farmer');
    ownerId = await insertTestUser(db(), 'provider');
    tomatoesId = await cropIdByName(db(), 'Tomatoes');
    const vegetablesId = (await categoryIdsBySlug(db())).get('vegetables') ?? '';
    providerId = await insertSearchProvider(db(), {
      ownerId,
      location: FACILITY,
      categoryIds: [vegetablesId],
      displayName: 'Presale test cold room',
      capacityTotal: 100,
      pricePerUnitPerDayKobo: 50_000,
    });
  });

  function build() {
    const logs = captureLogs();
    const payments = fakePaymentGateway();
    const services = createBookingServices({
      db: db(),
      config: testConfig,
      logger: logs.logger,
      sms: fakeSmsProvider().provider,
      gateway: payments.gateway,
    });
    const tasks = createBackgroundTasks();
    const routes = apiRoutes({
      db: db(),
      config: testConfig,
      logger: logs.logger,
      storage: fakePhotoStorage().storage,
      services,
      tasks,
      now: () => NOW,
    });
    const app = createApp(testConfig, { db: db(), logger: logs.logger, routes });
    return { app, logs, services, tasks };
  }

  type Target = ReturnType<typeof build>;

  async function bearer(userId: string): Promise<string> {
    const user = await db()
      .selectFrom('users')
      .select(['id', 'coldlink_id', 'roles'])
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    const token = await tokens.sign({
      sub: user.id,
      cid: user.coldlink_id,
      roles: user.roles as UserRole[],
    });
    return `Bearer ${token}`;
  }

  async function postBooking(target: Target, changes: Record<string, unknown> = {}) {
    return request(target.app)
      .post('/api/v1/bookings')
      .set('Authorization', await bearer(farmerId))
      .send({
        provider_id: providerId,
        crop_id: tomatoesId,
        quantity: 10,
        capacity_unit: 'crates',
        days: 7,
        start_date: START,
        ...changes,
      });
  }

  async function book(target: Target, changes: Record<string, unknown> = {}) {
    const response = await postBooking(target, changes);
    expect(response.status).toBe(201);
    return farmerBookingSchema.parse(response.body);
  }

  async function bookAndPay(target: Target, changes: Record<string, unknown> = {}) {
    const booking = await book(target, changes);
    const started = await request(target.app)
      .post('/api/v1/payments/initialize')
      .set('Authorization', await bearer(farmerId))
      .send({ booking_id: booking.id });
    const { reference } = initializedPaymentSchema.parse(started.body);
    const body = JSON.stringify(
      chargeSuccessEvent({ reference, amount: booking.total_charged_online_kobo }),
    );
    await request(target.app)
      .post('/api/v1/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', signWebhook(body))
      .send(body);
    await target.tasks.drain();
    return booking;
  }

  async function move(target: Target, bookingId: string, to: BookingStatus, actor: BookingActor) {
    const result = await transitionBooking(db(), target.services.hooks, { bookingId, to, actor });
    await runAfterCommitHooks(target.logs.logger, result);
  }

  async function read(target: Target, path: string, userId = farmerId) {
    return request(target.app)
      .get(`/api/v1${path}`)
      .set('Authorization', await bearer(userId));
  }

  function listingsOf(bookingId: string) {
    return db()
      .selectFrom('produce_listings')
      .selectAll()
      .where('booking_id', '=', bookingId)
      .execute();
  }

  async function countRows() {
    const counts: number[] = [];
    for (const table of ['bookings', 'produce_listings'] as const) {
      const { n } = await db()
        .selectFrom(table)
        .select(sql<string>`count(*)`.as('n'))
        .executeTakeFirstOrThrow();
      counts.push(Number(n));
    }
    return counts;
  }

  describe('POST /bookings', () => {
    it('makes no listing without presale', async () => {
      const booking = await book(build());
      expect(booking.listing).toBeNull();
      expect(await listingsOf(booking.id)).toEqual([]);
    });

    it('inserts a draft listing with the booking, copying the rest from it', async () => {
      const booking = await book(build(), { presale: PRESALE });

      expect(booking.listing).toEqual({ ...PRESALE, status: 'draft', available_from: END });
      expect(await listingsOf(booking.id)).toEqual([
        expect.objectContaining({
          farmer_id: farmerId,
          provider_id: providerId,
          crop_id: tomatoesId,
          title: 'Tomatoes',
          ...PRESALE,
          available_quantity: PRESALE.quantity,
          available_from: END,
          status: 'draft',
        }),
      ]);
    });

    it('changes no price', async () => {
      const target = build();
      const plain = await book(target);
      const listed = await book(target, { presale: PRESALE });
      expect(listed.total_charged_online_kobo).toBe(DEPOSIT);
      expect(listed.total_charged_online_kobo).toBe(plain.total_charged_online_kobo);
      expect(listed.balance_due_kobo).toBe(plain.balance_due_kobo);
    });

    it('takes a presale and a pickup together', async () => {
      const booking = await book(build(), { presale: PRESALE, delivery: pickup });
      expect(booking.deliveries).toHaveLength(1);
      expect(booking.listing).toMatchObject({ ...PRESALE, status: 'draft' });
    });

    it.each([
      ['an extra field', { ...PRESALE, title: 'Best tomatoes' }, ''],
      ['a status', { ...PRESALE, status: 'active' }, ''],
      ['a zero price', { ...PRESALE, unit_price_kobo: 0 }, 'unit_price_kobo'],
      ['a price in naira with kobo', { ...PRESALE, unit_price_kobo: 10.5 }, 'unit_price_kobo'],
      ['a price past the bound', { ...PRESALE, unit_price_kobo: 1_000_000_001 }, 'unit_price_kobo'],
      ['no quantity', { unit_price_kobo: 731_300, unit: 'crate' }, 'quantity'],
      ['part of a basket', { ...PRESALE, quantity: 2.5 }, 'quantity'],
      ['a unit not offered', { ...PRESALE, unit: 'tonne' }, 'unit'],
    ])('refuses %s and writes nothing', async (_case, presale, field) => {
      const before = await countRows();
      const response = await postBooking(build(), { presale });
      expect(response.status).toBe(400);
      const { error } = errorResponseSchema.parse(response.body);
      expect(error).toMatchObject({
        code: 'validation_failed',
        details: [{ path: field === '' ? 'presale' : `presale.${field}` }],
      });
      expect(await countRows()).toEqual(before);
    });
  });

  describe('a booking that ends', () => {
    it('cancels the draft when the payment hold lapses', async () => {
      const target = build();
      const booking = await book(target, { presale: PRESALE });

      await move(target, booking.id, 'expired', { type: 'system' });

      expect((await listingsOf(booking.id))[0]?.status).toBe('cancelled');
      const shown = farmerBookingSchema.parse((await read(target, `/bookings/${booking.id}`)).body);
      expect(shown.listing).toMatchObject({ status: 'cancelled' });
    });

    it('cancels the draft when the facility rejects it', async () => {
      const target = build();
      const booking = await bookAndPay(target, { presale: PRESALE });

      await move(target, booking.id, 'rejected', { type: 'provider', id: ownerId });

      expect((await listingsOf(booking.id))[0]?.status).toBe('cancelled');
    });

    it('cancels the draft when the farmer cancels', async () => {
      const target = build();
      const booking = await bookAndPay(target, { presale: PRESALE });

      const response = await request(target.app)
        .post(`/api/v1/bookings/${booking.id}/cancel`)
        .set('Authorization', await bearer(farmerId));

      expect(cancelledBookingSchema.parse(response.body).listing?.status).toBe('cancelled');
    });

    it('keeps the draft through payment and acceptance', async () => {
      const target = build();
      const booking = await bookAndPay(target, { presale: PRESALE });
      await move(target, booking.id, 'confirmed', { type: 'provider', id: ownerId });

      expect((await listingsOf(booking.id))[0]?.status).toBe('draft');
    });
  });

  describe('who sees the listing', () => {
    it("shows it on the farmer's full booking only, not in the list", async () => {
      const target = build();
      const booking = await book(target, { presale: PRESALE });

      const full = farmerBookingSchema.parse((await read(target, `/bookings/${booking.id}`)).body);
      expect(full.listing).toEqual({ ...PRESALE, status: 'draft', available_from: END });

      const list = await read(target, '/bookings');
      expect(farmerBookingsResponseSchema.parse(list.body).data).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain('listing');
      expect(JSON.stringify(list.body)).not.toContain(String(PRESALE.unit_price_kobo));
    });

    it("gives another farmer's booking the same 404 as an unknown one", async () => {
      const target = build();
      const booking = await book(target, { presale: PRESALE });

      const response = await read(target, `/bookings/${booking.id}`, otherFarmerId);
      expect(response.status).toBe(404);
      expect(JSON.stringify(response.body)).not.toContain(String(PRESALE.unit_price_kobo));
    });

    it('leaves it out of every provider view of the booking', async () => {
      const target = build();
      const booking = await bookAndPay(target, { presale: PRESALE });
      const accepted = await request(target.app)
        .post(`/api/v1/bookings/${booking.id}/accept`)
        .set('Authorization', await bearer(ownerId));
      expect(accepted.status).toBe(200);

      const views = [
        accepted,
        await read(target, `/providers/${providerId}/dashboard`, ownerId),
        await read(target, `/providers/${providerId}/bookings?group=upcoming`, ownerId),
        await read(target, `/providers/${providerId}/bookings/${booking.id}`, ownerId),
      ];
      for (const view of views) {
        expect(view.status).toBe(200);
        const text = JSON.stringify(view.body);
        expect(text).toContain(booking.code);
        expect(text).not.toContain('listing');
        expect(text).not.toContain(String(PRESALE.unit_price_kobo));
        expect(text).not.toContain(PRESALE.unit);
      }
    });
  });
});
