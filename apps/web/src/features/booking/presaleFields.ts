import type { TFunction } from 'i18next';
import {
  isPresaleUnit,
  nairaToKobo,
  presaleDetailsSchema,
  type CapacityUnit,
  type PresaleDetailsBody,
  type PresaleUnit,
} from '@coldlink/shared';
import { formatKobo, formatNumber } from '../../i18n/format';

// The presale listing as the farmer fills it in at review (PRD 7.4 step 3).
export interface PresaleFormValues {
  unit: PresaleUnit | '';
  quantity: string;
  /** In naira, as typed. */
  price: string;
}

export type PresaleField = keyof PresaleFormValues;
export type PresaleFormErrors = Partial<Record<PresaleField, string>>;

// A booking in crates or kg is often sold the same way, so those start filled in.
const sameUnit: Partial<Record<CapacityUnit, PresaleUnit>> = { crates: 'crate', kg: 'kg' };

export const emptyPresaleForm = (booking: {
  unit: CapacityUnit;
  quantity: number;
}): PresaleFormValues => {
  const unit = sameUnit[booking.unit];
  return {
    unit: unit ?? '',
    quantity: unit === undefined ? '' : String(booking.quantity),
    price: '',
  };
};

const shape = presaleDetailsSchema.shape;

const readNumber = (text: string) => {
  const trimmed = text.trim().replaceAll(',', '');
  return trimmed === '' ? undefined : Number(trimmed);
};

const readQuantity = (text: string, unit: PresaleUnit | '') => {
  const quantity = readNumber(text);
  if (quantity === undefined || !shape.quantity.safeParse(quantity).success) return undefined;
  return unit !== 'kg' && !Number.isInteger(quantity) ? undefined : quantity;
};

// Typed in naira and sent in kobo; nairaToKobo refuses anything finer than a kobo.
const readPrice = (text: string): number | undefined => {
  const naira = readNumber(text);
  if (naira === undefined || !Number.isFinite(naira) || naira <= 0) return undefined;
  try {
    const kobo = nairaToKobo(naira);
    return shape.unit_price_kobo.safeParse(kobo).success ? kobo : undefined;
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
};

type ReadPresaleForm = { details: PresaleDetailsBody } | { errors: PresaleFormErrors };

/** The request body's presale details, or what to fix, field by field. */
export const readPresaleForm = (values: PresaleFormValues, t: TFunction): ReadPresaleForm => {
  const { unit } = values;
  const quantity = readQuantity(values.quantity, unit);
  const price = readPrice(values.price);
  if (unit !== '' && quantity !== undefined && price !== undefined) {
    return { details: { unit, quantity, unit_price_kobo: price } };
  }
  const errors: PresaleFormErrors = {};
  if (unit === '') errors.unit = t('booking.presale.errors.unit');
  if (quantity === undefined) {
    errors.quantity = t(
      unit === 'kg' ? 'booking.presale.errors.quantity' : 'booking.presale.errors.wholeQuantity',
    );
  }
  if (price === undefined) errors.price = t('booking.presale.errors.price');
  return { errors };
};

const API_FIELDS: Record<string, PresaleField> = {
  unit: 'unit',
  quantity: 'quantity',
  unit_price_kobo: 'price',
};

/** The form field an API body path (`presale.quantity`) is about. */
export const presaleFieldOf = (path: string): PresaleField | undefined => {
  const [first, second] = path.split('.');
  return first === 'presale' && second !== undefined ? API_FIELDS[second] : undefined;
};

type ListingTerms = { unit_price_kobo: number; quantity: number; unit: string };

/** "₦5,000 per crate". A unit the form does not offer is shown as stored (decision 34). */
export const listingPriceText = ({ unit_price_kobo, unit }: ListingTerms, t: TFunction) =>
  t('booking.presale.pricePer', {
    price: formatKobo(unit_price_kobo),
    unit: isPresaleUnit(unit) ? t(`booking.presale.unitName.${unit}`) : unit,
  });

/** "40 crates", "12.5 kg". */
export const listingAmountText = ({ quantity, unit }: ListingTerms, t: TFunction) =>
  isPresaleUnit(unit)
    ? t(`booking.presale.amount.${unit}`, { count: quantity, quantity: formatNumber(quantity) })
    : t('booking.presale.amountOther', { quantity: formatNumber(quantity), unit });
