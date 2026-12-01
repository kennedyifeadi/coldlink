import type { PresaleDetails } from '@coldlink/shared';
import type { Transaction } from 'kysely';
import type { Database } from '../db/client.js';
import type { DB } from '../db/schema.js';

/**
 * Inserts the booking's presale listing in `draft` (PRD 7.10). The farmer, facility, crop and the
 * day it is available are copied from the booking, and the title is the crop's name; the farmer
 * states only the price, quantity and unit.
 */
export async function insertBookingListing(
  trx: Transaction<DB>,
  bookingId: string,
  presale: PresaleDetails,
): Promise<void> {
  const booking = await trx
    .selectFrom('bookings')
    .innerJoin('crops', 'crops.id', 'bookings.crop_id')
    .select([
      'bookings.farmer_id',
      'bookings.provider_id',
      'bookings.crop_id',
      'bookings.end_date',
      'crops.name as crop_name',
    ])
    .where('bookings.id', '=', bookingId)
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('produce_listings')
    .values({
      farmer_id: booking.farmer_id,
      provider_id: booking.provider_id,
      booking_id: bookingId,
      crop_id: booking.crop_id,
      title: booking.crop_name,
      quantity: presale.quantity,
      unit: presale.unit,
      unit_price_kobo: presale.unit_price_kobo,
      available_quantity: presale.quantity,
      available_from: booking.end_date,
      status: 'draft',
    })
    .execute();
}

/** Cancels the booking's listing while it is still a draft, as its booking ends (decision 161). */
export async function cancelBookingListing(trx: Transaction<DB>, bookingId: string): Promise<void> {
  await trx
    .updateTable('produce_listings')
    .set({ status: 'cancelled' })
    .where('booking_id', '=', bookingId)
    .where('status', '=', 'draft')
    .execute();
}

/** The listing for the farmer's own full booking; nothing else reads a listing (decision 161). */
export function findBookingListing(db: Database, bookingId: string) {
  return db
    .selectFrom('produce_listings')
    .select(['unit_price_kobo', 'quantity', 'unit', 'status', 'available_from'])
    .where('booking_id', '=', bookingId)
    .executeTakeFirst();
}

export type BookingListingRow = NonNullable<Awaited<ReturnType<typeof findBookingListing>>>;
