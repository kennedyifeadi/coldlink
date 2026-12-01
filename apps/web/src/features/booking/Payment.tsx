import React, { useEffect, type ReactNode } from 'react';
import { TimerOff } from 'lucide-react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  validationIssueSchema,
  type CreateBookingBody,
  type DeliveryDetailsBody,
  type DeliveryQuote,
  type PresaleDetailsBody,
} from '@coldlink/shared';
import * as z from 'zod';
import { bookingKey, bookingQuery, createBooking, initializePayment } from '../../api/bookings';
import { isApiError } from '../../api/client';
import { describeApiError } from '../../api/describeError';
import { cropsQuery } from '../../api/referenceData';
import TopNavBar from '../../components/TopNavBar';
import BottomNav from '../../components/BottomNav';
import ErrorMessage from '../../components/ui/ErrorMessage';
import Notice from '../../components/ui/Notice';
import PageHeader from '../../components/ui/PageHeader';
import Card from '../../components/ui/Card';
import CardTitle from '../../components/ui/CardTitle';
import PrimaryButton from '../../components/ui/PrimaryButton';
import SummaryRow from '../../components/ui/SummaryRow';
import { formatDate, formatKobo, formatLagosTime } from '../../i18n/format';
import { useSessionStore } from '../../session/sessionContext';
import {
  BookingProgress,
  BrokenBookingLink,
  FacilityGone,
  LoadFailed,
  ProblemScreen,
  QuoteProblemNotice,
} from './BookingStates';
import { bookingStepPath, readBookingRoute, type BookingRoute } from './bookingIntent';
import { BookingSummary, PayNowNotice, type BookingTerms } from './BookingSummary';
import { deliveryFieldOf } from './deliveryFields';
import { confirmationPath, heldBookingPath, holdIsRunning, readHeldBookingId } from './paymentFlow';
import {
  readDraftFlags,
  useBookingDraft,
  useBookingDraftFlow,
  withDraftFlags,
} from './bookingDraft';
import { listingAmountText, listingPriceText, presaleFieldOf } from './presaleFields';
import { readBookingProblem, useBooking } from './useBooking';
import {
  isStepError,
  PaymentStepError,
  runStep,
  usePaymentAttempt,
  type PaymentStep,
} from './usePaymentAttempt';

type PayFrom =
  | { kind: 'new'; body: CreateBookingBody; quotedTotalKobo: number }
  | { kind: 'held'; bookingId: string };

interface HeldBookingState {
  priceChanged?: boolean;
}

type Attempt = ReturnType<typeof usePaymentAttempt<PayFrom>>;

const causeIn = (error: unknown, step: PaymentStep) =>
  isStepError(error, step) ? error.cause : undefined;

const PaymentScreen = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col min-h-screen bg-background pb-24">
      <TopNavBar title={t('booking.payment.navTitle')} showBack={true} />
      <BookingProgress step="pay" />
      <PageHeader title={t('booking.payment.title')} intro={t('booking.payment.intro')} />

      <div className="flex flex-col gap-4 px-5 pt-5 pb-6">{children}</div>

      <BottomNav activeTab="find" />
    </div>
  );
};

const PaymentSkeleton = () => {
  const { t } = useTranslation();

  return (
    <PaymentScreen>
      <p role="status" className="text-copy-muted text-label font-medium">
        {t('booking.loading')}
      </p>
      <div aria-hidden="true" className="flex flex-col gap-4">
        <div className="h-64 rounded-xl bg-surface-muted" />
        <div className="h-28 rounded-xl bg-surface-sunken" />
      </div>
    </PaymentScreen>
  );
};

interface PayButtonProps {
  terms: BookingTerms;
  attempt: Attempt;
  onPay: () => void;
}

/** The one action: pay the exact amount shown, or, after a failed try, say why and try again. */
const PayButton = ({ terms, attempt, onPay }: PayButtonProps) => {
  const { t } = useTranslation();
  const failure = attempt.error instanceof PaymentStepError ? attempt.error.cause : attempt.error;

  return (
    <div className="flex flex-col gap-3 mt-2">
      {attempt.redirecting && (
        <p role="status" className="text-copy-muted text-body">
          {t('booking.payment.openingNote')}
        </p>
      )}
      {failure !== null && <ErrorMessage>{describeApiError(failure, t)}</ErrorMessage>}
      <PrimaryButton onClick={onPay} disabled={attempt.redirecting}>
        {attempt.redirecting
          ? t('booking.payment.opening')
          : isApiError(failure, 'network')
            ? t('common.tryAgain')
            : t('booking.payAmount', { amount: formatKobo(terms.total_charged_online_kobo) })}
      </PrimaryButton>
    </div>
  );
};

const PriceChangedNotice = () => {
  const { t } = useTranslation();

  return (
    <Notice tone="error" role="alert" title={t('booking.payment.priceChangedTitle')}>
      {t('booking.payment.priceChangedBody')}
    </Notice>
  );
};

const validationDetailsSchema = z.array(validationIssueSchema);

/** Whether `POST /bookings` refused a field of review's, which only review can change. */
const isReviewProblem = (error: unknown, isField: (path: string) => boolean) =>
  isApiError(error, 'validation_failed') &&
  (validationDetailsSchema.safeParse(error.details).data ?? []).some(({ path }) => isField(path));

const isPickupField = (path: string) =>
  path.startsWith('delivery.') && deliveryFieldOf(path) !== undefined;

const isPresaleField = (path: string) => presaleFieldOf(path) !== undefined;

/** What the driver is told and what it costs, as the farmer gave it at review. */
const PickupSummary = ({
  details,
  quote,
}: {
  details: DeliveryDetailsBody;
  quote: DeliveryQuote;
}) => {
  const { t } = useTranslation();

  return (
    <Card className="p-5">
      <CardTitle>{t('booking.delivery.summaryTitle')}</CardTitle>
      <div className="flex flex-col gap-3">
        <SummaryRow label={t('booking.delivery.day')} value={formatDate(details.scheduled_for)} />
        <SummaryRow label={t('booking.delivery.address')} value={details.address_text} />
        <SummaryRow
          label={t('booking.delivery.fee')}
          value={formatKobo(quote.fee_kobo)}
          variant="highlight"
        />
      </div>
    </Card>
  );
};

/** The listing to be saved with the booking, as the farmer gave it at review. */
const PresaleSummary = ({ details }: { details: PresaleDetailsBody }) => {
  const { t } = useTranslation();

  return (
    <Card className="p-5">
      <CardTitle>{t('booking.presale.summaryTitle')}</CardTitle>
      <div className="flex flex-col gap-3">
        <SummaryRow label={t('booking.presale.price')} value={listingPriceText(details, t)} />
        <SummaryRow label={t('booking.presale.quantity')} value={listingAmountText(details, t)} />
      </div>
      <p className="text-copy-muted text-label mt-3">{t('booking.presale.comingSoon')}</p>
    </Card>
  );
};

interface ReviewProblemProps {
  title: string;
  body: string;
  action: string;
  onAction: () => void;
}

/** A detail given at review that `POST /bookings` refused, with the way back to change it. */
const ReviewProblem = ({ title, body, action, onAction }: ReviewProblemProps) => (
  <>
    <Notice tone="error" role="alert" title={title}>
      {body}
    </Notice>
    <PrimaryButton onClick={onAction}>{action}</PrimaryButton>
  </>
);

/** Back to review of the same terms, which asks for the latest space and price. */
const useStartAgain = (route: BookingRoute | undefined) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return () => {
    if (!route) return;
    // A quote cached before this one failed would show space that is gone.
    queryClient.removeQueries({ queryKey: ['quote'] });
    void navigate(bookingStepPath('review', route.providerId, route.intent), { replace: true });
  };
};

const HoldExpired = ({ route }: { route: BookingRoute }) => {
  const { t } = useTranslation();
  const startAgain = useStartAgain(route);

  return (
    <ProblemScreen
      navTitle={t('booking.payment.navTitle')}
      icon={TimerOff}
      title={t('booking.payment.holdExpiredTitle')}
      body={t('booking.payment.holdExpiredBody')}
      action={t('booking.payment.startAgain')}
      onAction={startAgain}
    />
  );
};

const PayNewBooking = ({ route, attempt }: { route: BookingRoute; attempt: Attempt }) => {
  const navigate = useNavigate();
  const flags = readDraftFlags(new URLSearchParams(useLocation().search));
  const draft = useBookingDraft(route).draft;
  const details = draft?.pickup?.details;
  const listing = draft?.presale?.details;
  const pickup =
    details &&
    ({
      location: details.location,
      load_quantity: details.load_quantity,
      load_unit: details.load_unit,
    } as const);
  const booking = useBooking(flags.pickup ? pickup : undefined);
  const crops = useQuery(cropsQuery);
  const { t } = useTranslation();
  const navTitle = t('booking.payment.navTitle');
  const bookFailure = causeIn(attempt.error, 'book');
  const reviewPath = withDraftFlags(
    bookingStepPath('review', route.providerId, route.intent),
    flags,
  );

  // A reload lost the pickup or listing: ask for them again rather than show a total without the
  // pickup's fee, or book without the listing the farmer asked for.
  if ((flags.pickup && !details) || (flags.presale && !listing)) {
    return <Navigate to={reviewPath} replace />;
  }
  if (booking.status === 'invalidLink') return <BrokenBookingLink />;
  if (booking.status === 'gone' || isApiError(bookFailure, 'not_found')) {
    return <FacilityGone navTitle={navTitle} />;
  }
  if (booking.status === 'failed') return <LoadFailed navTitle={navTitle} {...booking} />;
  if (crops.isError) {
    return (
      <LoadFailed
        navTitle={navTitle}
        error={crops.error}
        retry={() => void crops.refetch()}
        retrying={crops.isFetching}
      />
    );
  }
  const crop =
    booking.status === 'ready'
      ? crops.data?.data.find(({ id }) => id === booking.route.intent.crop_id)
      : undefined;
  if (crops.isSuccess && booking.status === 'ready' && !crop) return <BrokenBookingLink />;
  if (booking.status !== 'ready' || !crop) return <PaymentSkeleton />;

  const { provider, quote } = booking;
  const problem = booking.problem ?? readBookingProblem(bookFailure);
  const asked = { quantity: route.intent.quantity, unit: route.intent.capacity_unit };
  const delivery = flags.pickup ? details : undefined;
  const presale = flags.presale ? listing : undefined;
  const pickupProblem = isReviewProblem(bookFailure, isPickupField);
  const presaleProblem = isReviewProblem(bookFailure, isPresaleField);

  return (
    <PaymentScreen>
      <BookingSummary facility={provider} cropName={crop.name} terms={quote} />
      {problem && <QuoteProblemNotice problem={problem} asked={asked} />}
      {quote && delivery && quote.delivery && (
        <PickupSummary details={delivery} quote={quote.delivery} />
      )}
      {presale && <PresaleSummary details={presale} />}
      {quote && !problem && pickupProblem && (
        <ReviewProblem
          title={t('booking.delivery.errors.checkPickup')}
          body={t('booking.delivery.errors.checkPickupBody')}
          action={t('booking.delivery.errors.changePickup')}
          onAction={() => void navigate(reviewPath)}
        />
      )}
      {quote && !problem && !pickupProblem && presaleProblem && (
        <ReviewProblem
          title={t('booking.presale.errors.checkListing')}
          body={t('booking.presale.errors.checkListingBody')}
          action={t('booking.presale.errors.changeListing')}
          onAction={() => void navigate(reviewPath)}
        />
      )}
      {quote && !problem && !pickupProblem && !presaleProblem && (
        <>
          <PayNowNotice terms={quote} facility={provider.display_name} />
          <PayButton
            terms={quote}
            attempt={attempt}
            onPay={() =>
              attempt.start({
                kind: 'new',
                body: {
                  ...route.intent,
                  provider_id: route.providerId,
                  ...(delivery && { delivery }),
                  ...(presale && { presale }),
                },
                // Includes the pickup's fee, so a changed fee is a changed price too.
                quotedTotalKobo: quote.total_charged_online_kobo,
              })
            }
          />
        </>
      )}
    </PaymentScreen>
  );
};

interface PayHeldBookingProps {
  route: BookingRoute;
  bookingId: string;
  attempt: Attempt;
}

const PayHeldBooking = ({ route, bookingId, attempt }: PayHeldBookingProps) => {
  const store = useSessionStore();
  const { t } = useTranslation();
  const state = useLocation().state as HeldBookingState | null;
  const held = useQuery(bookingQuery(store.authorizedRequest, bookingId));
  const navTitle = t('booking.payment.navTitle');
  const { clear: clearDraft } = useBookingDraftFlow();

  // The booking holds its pickup now, so the details typed at review leave memory. Not when the
  // booking is made: the URL names it only after that render, and until then a missing draft
  // reads as one a reload lost.
  useEffect(() => clearDraft(), [clearDraft]);

  if (isApiError(held.error, 'not_found')) return <BrokenBookingLink />;
  if (held.isError) {
    return (
      <LoadFailed
        navTitle={navTitle}
        error={held.error}
        retry={() => void held.refetch()}
        retrying={held.isFetching}
      />
    );
  }
  if (!held.data) return <PaymentSkeleton />;

  const booking = held.data;
  if (booking.provider.id !== route.providerId) return <BrokenBookingLink />;
  if (booking.status !== 'payment_pending' && booking.status !== 'expired') {
    return <Navigate to={confirmationPath(booking.id)} replace />;
  }
  // Judged when the booking was read; a hold that lapses after that is refused by initialize.
  if (!holdIsRunning(booking, held.dataUpdatedAt)) return <HoldExpired route={route} />;

  return (
    <PaymentScreen>
      <BookingSummary facility={booking.provider} cropName={booking.crop.name} terms={booking} />
      {state?.priceChanged && <PriceChangedNotice />}
      <PayNowNotice terms={booking} facility={booking.provider.display_name} />
      <p className="text-copy-muted text-body">
        {t('booking.payment.holdUntil', formatLagosTime(booking.payment_expires_at!))}
      </p>
      <PayButton
        terms={booking}
        attempt={attempt}
        onPay={() => attempt.start({ kind: 'held', bookingId: booking.id })}
      />
    </PaymentScreen>
  );
};

const Payment = () => {
  const { providerId } = useParams();
  const { search } = useLocation();
  const navigate = useNavigate();
  const store = useSessionStore();
  const queryClient = useQueryClient();
  const query = new URLSearchParams(search);
  const route = readBookingRoute(providerId, query);
  const heldId = readHeldBookingId(query);
  const startAgain = useStartAgain(route);

  // The screen stays mounted when the new booking's id goes into the URL, so the attempt that made
  // it carries on to Paystack and its errors stay on screen.
  const attempt = usePaymentAttempt(async (from: PayFrom) => {
    let bookingId = from.kind === 'held' ? from.bookingId : undefined;
    if (from.kind === 'new' && route) {
      let booking;
      try {
        booking = await createBooking(store.authorizedRequest, from.body);
      } catch (error) {
        // Someone took the space since the quote: review shows what is free now.
        if (isApiError(error, 'conflict')) {
          startAgain();
          return undefined;
        }
        throw new PaymentStepError('book', error);
      }
      queryClient.setQueryData(bookingKey(booking.id), booking);
      const priceChanged = booking.total_charged_online_kobo !== from.quotedTotalKobo;
      void navigate(heldBookingPath(route, booking.id), {
        replace: true,
        state: { priceChanged } satisfies HeldBookingState,
      });
      // The farmer only ever pays an amount they have seen.
      if (priceChanged) return undefined;
      bookingId = booking.id;
    }
    if (bookingId === undefined) return undefined;
    const charge = await runStep('pay', () =>
      initializePayment(store.authorizedRequest, bookingId),
    );
    return charge.authorization_url;
  });

  if (!route || heldId === undefined) return <BrokenBookingLink />;
  // The hold ran out before Paystack was asked (decision 92).
  if (isApiError(causeIn(attempt.error, 'pay'), 'conflict')) return <HoldExpired route={route} />;
  return heldId === null ? (
    <PayNewBooking route={route} attempt={attempt} />
  ) : (
    <PayHeldBooking route={route} bookingId={heldId} attempt={attempt} />
  );
};

export default Payment;
