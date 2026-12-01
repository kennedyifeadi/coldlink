import React from 'react';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { presaleUnits, type PresaleUnit } from '@coldlink/shared';
import Card from '../../components/ui/Card';
import Notice from '../../components/ui/Notice';
import { ChoiceList, TextField } from '../provider/fields';
import type { PresaleFormErrors, PresaleFormValues } from './presaleFields';

const COMING_SOON_ID = 'presale-coming-soon';

interface PresaleSectionProps {
  wanted: boolean;
  onChoose: (wanted: boolean) => void;
  values: PresaleFormValues;
  onChange: (changes: Partial<PresaleFormValues>) => void;
  errors: PresaleFormErrors;
  detailsLost: boolean;
}

/** PRD 7.4 step 3 and 7.10: an optional presale listing, saved as a draft with the booking. */
const PresaleSection = ({
  wanted,
  onChoose,
  values,
  onChange,
  errors,
  detailsLost,
}: PresaleSectionProps) => {
  const { t } = useTranslation();
  const unit = values.unit === '' ? undefined : values.unit;

  return (
    <Card className="p-5 flex flex-col gap-5">
      {detailsLost && <Notice tone="waiting">{t('booking.presale.detailsLost')}</Notice>}
      <div>
        <label className="relative flex items-start gap-3 cursor-pointer min-h-11">
          <input
            type="checkbox"
            checked={wanted}
            onChange={(e) => onChoose(e.target.checked)}
            aria-describedby={COMING_SOON_ID}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className={`w-6 h-6 mt-0.5 rounded-md border-2 flex items-center justify-center shrink-0 transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary ${
              wanted ? 'bg-primary border-primary text-white' : 'border-line-strong bg-surface'
            }`}
          >
            {wanted && <Check size={16} strokeWidth={3} />}
          </span>
          <span className="text-body font-semibold text-ink">{t('booking.presale.optIn')}</span>
        </label>
        <p id={COMING_SOON_ID} className="text-copy-muted text-label mt-1 pl-9">
          {t('booking.presale.comingSoon')}
        </p>
      </div>
      {wanted && (
        <>
          <ChoiceList<PresaleUnit>
            name="presale-unit"
            legend={t('booking.presale.unitLabel')}
            choices={presaleUnits.map((option) => ({
              value: option,
              label: t(`booking.presale.unit.${option}`),
            }))}
            value={unit}
            onChange={(choice) => onChange({ unit: choice })}
            error={errors.unit}
          />
          <TextField
            id="presale-quantity"
            label={t('booking.presale.quantityLabel')}
            inputMode="decimal"
            value={values.quantity}
            onChange={(quantity) => onChange({ quantity })}
            error={errors.quantity}
            {...(unit && { suffix: t(`booking.presale.units.${unit}`) })}
          />
          <TextField
            id="presale-price"
            label={
              unit
                ? t('booking.presale.priceLabelFor', {
                    unit: t(`booking.presale.unitName.${unit}`),
                  })
                : t('booking.presale.priceLabel')
            }
            hint={t('booking.presale.priceHint')}
            inputMode="decimal"
            placeholder={t('booking.presale.pricePlaceholder')}
            suffix={t('booking.presale.naira')}
            value={values.price}
            onChange={(price) => onChange({ price })}
            error={errors.price}
          />
        </>
      )}
    </Card>
  );
};

export default PresaleSection;
