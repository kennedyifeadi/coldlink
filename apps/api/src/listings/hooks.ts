import { bookingEndStatuses, type TransitionHooks } from '../bookings/hooks.js';
import { cancelBookingListing } from './store.js';

/**
 * A booking that is rejected, expires, is cancelled or is a no-show cancels its draft listing in
 * the same transaction, as it does its deliveries (decision 144): that produce will not be stored.
 */
export function registerListingHooks(hooks: TransitionHooks): void {
  for (const to of bookingEndStatuses) {
    hooks.inTransaction({
      name: `cancel_listing_on_${to}`,
      on: { to },
      run: (trx, { bookingId }) => cancelBookingListing(trx, bookingId),
    });
  }
}
