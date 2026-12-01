import * as z from 'zod';
import { listingStatusSchema } from './enums.js';
import { koboSchema } from './money.js';
import { pricingInputSchema } from './pricing.js';

// The presale opt-in at booking (PRD 5.11, 7.10). `produce_listings.unit` is free text (decision
// 34), but the booking form offers only these (decision 161), so a listing read back may in
// principle carry another unit.

export const presaleUnits = ['crate', 'basket', 'bag', 'kg', 'tuber', 'bunch', 'piece'] as const;
export type PresaleUnit = (typeof presaleUnits)[number];
export const presaleUnitSchema = z.enum(presaleUnits);

export function isPresaleUnit(unit: string): unit is PresaleUnit {
  return (presaleUnits as readonly string[]).includes(unit);
}

/** ₦10,000,000 a unit: far above any produce price, so a larger one is a typing slip. */
export const PRESALE_MAX_UNIT_PRICE_KOBO = 1_000_000_000;

/** What the farmer states when opting in; the API sets everything else from the booking. */
export const presaleDetailsSchema = z
  .strictObject({
    unit_price_kobo: koboSchema
      .positive('Must be greater than 0')
      .max(PRESALE_MAX_UNIT_PRICE_KOBO, 'Must be ₦10,000,000 or less'),
    quantity: pricingInputSchema.shape.quantity,
    unit: presaleUnitSchema,
  })
  .refine((body) => body.unit === 'kg' || Number.isInteger(body.quantity), {
    path: ['quantity'],
    message: 'Must be a whole number',
  });
export type PresaleDetailsBody = z.input<typeof presaleDetailsSchema>;
export type PresaleDetails = z.output<typeof presaleDetailsSchema>;

/** The farmer's own listing on their full booking, and nowhere else (decision 162). */
export const bookingListingSchema = z.strictObject({
  unit_price_kobo: koboSchema.positive(),
  quantity: z.number().positive(),
  unit: z.string(),
  status: listingStatusSchema,
  /** The booking's end date, when the produce leaves storage. */
  available_from: z.iso.date(),
});
export type BookingListing = z.infer<typeof bookingListingSchema>;
