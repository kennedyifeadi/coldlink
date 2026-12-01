import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { createBookingBodySchema, type BookingListing } from '@coldlink/shared';
import { bodyOf, jsonResponse, mockApi, requestsTo, sessionFixture } from '../../test/api';
import {
  CHECKOUT_URL,
  DUGBE_BOOKING_ID,
  dugbeBooking,
  dugbePaymentPath,
  dugbeProvider,
  dugbeQuote,
  dugbeReviewPath,
  PAYMENT_REFERENCE,
  paidDugbeBooking,
  tenCratesForAWeek,
} from '../../test/bookingFixtures';
import { renderApp, SCREEN_TIMEOUT } from '../../test/renderApp';
import { cropsResponse, dugbe } from '../../test/searchFixtures';

const signedIn = { 'POST /auth/refresh': jsonResponse(200, sessionFixture()) };
const reviewing = {
  ...signedIn,
  'GET /crops': jsonResponse(200, cropsResponse),
  [`GET /providers/${dugbe.provider.id}`]: jsonResponse(200, dugbeProvider),
  'POST /bookings/quote': jsonResponse(200, dugbeQuote()),
};
const initialized = {
  'POST /payments/initialize': jsonResponse(200, {
    authorization_url: CHECKOUT_URL,
    reference: PAYMENT_REFERENCE,
  }),
};
const listing: BookingListing = {
  unit_price_kobo: 731_300,
  quantity: 40,
  unit: 'basket',
  status: 'draft',
  available_from: '2026-11-17',
};

const COMING_SOON =
  "Presale is coming soon. We'll save your listing and let you know when buyers can see it.";
const OPT_IN = 'List this produce for presale (coming soon)';

const NOW = new Date('2026-11-10T09:00:00Z');
const FLOW_TIMEOUT = { timeout: 30_000 };
const PAGE_CHANGE_TIMEOUT = { timeout: 15_000 };

const currentPath = () => screen.getByTestId('location').textContent;
const currentQuery = () => screen.getByTestId('location-search').textContent ?? '';
const waitForPath = (path: string) =>
  vi.waitFor(() => expect(currentPath()).toBe(path), PAGE_CHANGE_TIMEOUT);

const optIn = async (user: UserEvent) => {
  await user.click(await screen.findByRole('checkbox', { name: OPT_IN }, SCREEN_TIMEOUT));
};

const fillListing = async (user: UserEvent, { quantity = '40', price = '7,313' } = {}) => {
  await user.click(screen.getByRole('radio', { name: 'By the basket' }));
  await user.clear(screen.getByLabelText('How much to sell'));
  await user.type(screen.getByLabelText('How much to sell'), quantity);
  await user.type(screen.getByLabelText('Price per basket'), price);
};

let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
});

describe('presale at review', FLOW_TIMEOUT, () => {
  it('is off by default, and the booking is made without a listing', async () => {
    const fetchMock = mockApi({
      ...reviewing,
      'POST /bookings': jsonResponse(201, dugbeBooking()),
      ...initialized,
    });
    const user = renderApp(dugbeReviewPath);

    expect(await screen.findByRole('checkbox', { name: OPT_IN }, SCREEN_TIMEOUT)).not.toBeChecked();
    expect(screen.getByText(COMING_SOON)).toBeVisible();
    expect(screen.queryByLabelText('How much to sell')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pay ₦10,500' }));
    await waitForPath(`/payment/${dugbe.provider.id}`);
    expect(new URLSearchParams(currentQuery()).has('presale')).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Pay ₦10,500' }, SCREEN_TIMEOUT));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(CHECKOUT_URL));
    const [booking] = requestsTo(fetchMock, 'POST', '/bookings');
    expect(bodyOf(booking!)).not.toHaveProperty('presale');
  });

  it('opens the listing when ticked, starting from the booking, and closes it again', async () => {
    mockApi(reviewing);
    const user = renderApp(dugbeReviewPath);
    await optIn(user);

    // The booking is in crates, so the listing starts in crates with the same number.
    expect(screen.getByRole('radio', { name: 'By the crate' })).toBeChecked();
    expect(screen.getByLabelText('How much to sell')).toHaveValue('10');
    expect(screen.getByLabelText('Price per crate')).toHaveValue('');
    // The listing changes no price.
    expect(screen.getByRole('button', { name: 'Pay ₦10,500' })).toBeVisible();

    await user.click(screen.getByRole('checkbox', { name: OPT_IN }));
    expect(screen.queryByLabelText('How much to sell')).not.toBeInTheDocument();
  });

  it('asks for a price and a whole quantity before paying', async () => {
    mockApi(reviewing);
    const user = renderApp(dugbeReviewPath);
    await optIn(user);
    await fillListing(user, { quantity: '2.5', price: '0' });

    await user.click(screen.getByRole('button', { name: 'Pay ₦10,500' }));

    expect(screen.getByText('Enter a whole number above 0.')).toBeVisible();
    expect(
      screen.getByText('Enter a price in naira, above 0 and up to ₦10,000,000.'),
    ).toBeVisible();
    expect(screen.getByLabelText('Price per basket')).toHaveAttribute('aria-invalid', 'true');
    expect(currentPath()).toBe(`/review/${dugbe.provider.id}`);
  });

  it('refuses a price past ₦10,000,000 or finer than a kobo, and takes part of a kg', async () => {
    mockApi(reviewing);
    const user = renderApp(dugbeReviewPath);
    await optIn(user);
    await user.click(screen.getByRole('radio', { name: 'By the kg' }));
    await user.clear(screen.getByLabelText('How much to sell'));
    await user.type(screen.getByLabelText('How much to sell'), '12.5');

    for (const price of ['10000001', '50.005']) {
      await user.clear(screen.getByLabelText('Price per kg'));
      await user.type(screen.getByLabelText('Price per kg'), price);
      await user.click(screen.getByRole('button', { name: 'Pay ₦10,500' }));
      expect(
        screen.getByText('Enter a price in naira, above 0 and up to ₦10,000,000.'),
      ).toBeVisible();
    }
    expect(screen.queryByText('Enter a whole number above 0.')).not.toBeInTheDocument();
    expect(screen.queryByText('Enter how much, as a number above 0.')).not.toBeInTheDocument();
    expect(currentPath()).toBe(`/review/${dugbe.provider.id}`);
  });

  it('books with the listing in kobo, keeping its details out of the URL', async () => {
    const fetchMock = mockApi({
      ...reviewing,
      'POST /bookings': jsonResponse(201, dugbeBooking({ listing })),
      ...initialized,
    });
    const user = renderApp(dugbeReviewPath);
    await optIn(user);
    await fillListing(user);
    await user.click(screen.getByRole('button', { name: 'Pay ₦10,500' }));

    await waitForPath(`/payment/${dugbe.provider.id}`);
    expect(new URLSearchParams(currentQuery()).get('presale')).toBe('1');
    expect(currentQuery()).not.toMatch(/7313|731300|basket/);
    expect(await screen.findByText('Presale listing', undefined, SCREEN_TIMEOUT)).toBeVisible();
    expect(screen.getByText('₦7,313 per basket')).toBeVisible();
    expect(screen.getByText('40 baskets')).toBeVisible();
    expect(screen.getByText(COMING_SOON)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Pay ₦10,500' }));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(CHECKOUT_URL));
    const [booking] = requestsTo(fetchMock, 'POST', '/bookings');
    expect(bodyOf(booking!)).toEqual(
      createBookingBodySchema.parse({
        ...tenCratesForAWeek,
        provider_id: dugbe.provider.id,
        presale: { unit: 'basket', quantity: 40, unit_price_kobo: 731_300 },
      }),
    );
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('asks for the listing again after a reload loses it, booking nothing meanwhile', async () => {
    const fetchMock = mockApi(reviewing);
    renderApp(`${dugbePaymentPath}&presale=1`);

    expect(
      await screen.findByText(
        "Enter the listing details again. They aren't kept when the page reloads.",
        undefined,
        SCREEN_TIMEOUT,
      ),
    ).toBeVisible();
    expect(currentPath()).toBe(`/review/${dugbe.provider.id}`);
    expect(new URLSearchParams(currentQuery()).get('presale')).toBe('1');
    expect(screen.getByRole('checkbox', { name: OPT_IN })).toBeChecked();
    expect(screen.getByLabelText('Price per crate')).toHaveValue('');
    expect(requestsTo(fetchMock, 'POST', '/bookings')).toHaveLength(0);
  });

  it('sends the farmer back to review when the API refuses a listing detail', async () => {
    mockApi({
      ...reviewing,
      'POST /bookings': jsonResponse(400, {
        error: {
          code: 'validation_failed',
          message: 'Invalid request',
          details: [
            {
              location: 'body',
              path: 'presale.unit_price_kobo',
              message: 'Must be ₦10,000,000 or less',
            },
          ],
        },
      }),
    });
    const user = renderApp(dugbeReviewPath);
    await optIn(user);
    await fillListing(user);
    await user.click(screen.getByRole('button', { name: 'Pay ₦10,500' }));
    await waitForPath(`/payment/${dugbe.provider.id}`);
    await user.click(await screen.findByRole('button', { name: 'Pay ₦10,500' }, SCREEN_TIMEOUT));

    expect(
      await screen.findByText('Check the listing details', undefined, SCREEN_TIMEOUT),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Change listing details' }));
    await waitForPath(`/review/${dugbe.provider.id}`);
    expect(screen.getByLabelText('Price per basket')).toHaveValue('7,313');
  });
});

describe('the listing on the booking detail', FLOW_TIMEOUT, () => {
  const showBooking = (changes: Partial<BookingListing> | null) => {
    mockApi({
      ...signedIn,
      [`GET /bookings/${DUGBE_BOOKING_ID}`]: jsonResponse(
        200,
        paidDugbeBooking({ listing: changes === null ? null : { ...listing, ...changes } }),
      ),
    });
    renderApp(`/bookings/${DUGBE_BOOKING_ID}`);
  };

  it('shows the saved listing with when it is available and the coming-soon line', async () => {
    showBooking({});

    const card = await screen.findByRole('region', { name: 'Presale listing' }, SCREEN_TIMEOUT);
    expect(within(card).getByText('Saved')).toBeVisible();
    expect(within(card).getByText('₦7,313 per basket')).toBeVisible();
    expect(within(card).getByText('40 baskets')).toBeVisible();
    expect(within(card).getByText('Tue, 17 Nov 2026')).toBeVisible();
    expect(within(card).getByText(COMING_SOON)).toBeVisible();
  });

  it('says Cancelled once the listing is cancelled, and no longer promises a listing', async () => {
    showBooking({ status: 'cancelled' });

    const card = await screen.findByRole('region', { name: 'Presale listing' }, SCREEN_TIMEOUT);
    expect(within(card).getByText('Cancelled')).toBeVisible();
    expect(within(card).queryByText('Saved')).not.toBeInTheDocument();
    expect(within(card).queryByText(COMING_SOON)).not.toBeInTheDocument();
  });

  it('shows a unit the form does not offer as it was stored', async () => {
    showBooking({ unit: 'tray', quantity: 1 });

    const card = await screen.findByRole('region', { name: 'Presale listing' }, SCREEN_TIMEOUT);
    expect(within(card).getByText('₦7,313 per tray')).toBeVisible();
    expect(within(card).getByText('1 tray')).toBeVisible();
  });

  it('has no listing card without a listing', async () => {
    showBooking(null);

    expect(await screen.findByText('Total online', undefined, SCREEN_TIMEOUT)).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Presale listing' })).not.toBeInTheDocument();
  });
});
