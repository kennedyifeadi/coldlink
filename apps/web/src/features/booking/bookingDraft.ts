import { createContext, useContext } from 'react';
import type { DeliveryDetailsBody, PresaleDetailsBody } from '@coldlink/shared';
import { bookingStepPath, type BookingRoute } from './bookingIntent';
import type { DeliveryFormValues } from './deliveryFields';
import type { PresaleFormValues } from './presaleFields';

/** A pickup asked for at review (PRD 7.4 step 2). */
export interface PickupDraft {
  wanted: boolean;
  values: DeliveryFormValues;
  /** Set when the farmer goes on to pay with the form complete; any change clears it. */
  details?: DeliveryDetailsBody;
}

/** A presale listing asked for at review (PRD 7.4 step 3). */
export interface PresaleDraft {
  wanted: boolean;
  values: PresaleFormValues;
  /** Set when the farmer goes on to pay with the form complete; any change clears it. */
  details?: PresaleDetailsBody;
}

/**
 * What review adds to a booking, waiting for the booking to be made. Held in memory above the
 * routes, like the search draft, so it survives the sign-in before payment; it stays out of the
 * URL and browser storage, so a reload loses it.
 */
export interface BookingDraft {
  /** The booking it was filled in for: its facility and terms. */
  key: string;
  pickup?: PickupDraft;
  presale?: PresaleDraft;
}

export interface BookingDraftFlow {
  draft: BookingDraft | undefined;
  save: (draft: BookingDraft) => void;
  clear: () => void;
}

export const BookingDraftContext = createContext<BookingDraftFlow | null>(null);

export const useBookingDraftFlow = () => {
  const flow = useContext(BookingDraftContext);
  if (!flow) throw new Error('useBookingDraftFlow needs a BookingDraftProvider');
  return flow;
};

export const bookingDraftKey = ({ providerId, intent }: BookingRoute) =>
  bookingStepPath('review', providerId, intent);

/** The draft for this booking, never another one's. */
export const useBookingDraft = (route: BookingRoute | undefined) => {
  const flow = useBookingDraftFlow();
  const draft =
    route !== undefined && flow.draft?.key === bookingDraftKey(route) ? flow.draft : undefined;
  return { ...flow, draft };
};

// Say only that a pickup or a listing was asked for, never their details, so payment knows to ask
// again when a reload has lost them. Each is its own query parameter, set to 1.
const DRAFT_FLAGS = ['pickup', 'presale'] as const;

export type DraftFlags = Record<(typeof DRAFT_FLAGS)[number], boolean>;

export const withDraftFlags = (path: string, flags: DraftFlags) =>
  path +
  DRAFT_FLAGS.filter((flag) => flags[flag])
    .map((flag) => `&${flag}=1`)
    .join('');

export const readDraftFlags = (query: URLSearchParams): DraftFlags => ({
  pickup: query.get('pickup') === '1',
  presale: query.get('presale') === '1',
});
