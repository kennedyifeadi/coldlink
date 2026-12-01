import React, { useCallback, useMemo, useState, type ReactNode } from 'react';
import { BookingDraftContext, type BookingDraft, type BookingDraftFlow } from './bookingDraft';

// Above the routes, so what review adds to a booking survives signing in before payment.
const BookingDraftProvider = ({ children }: { children: ReactNode }) => {
  const [draft, setDraft] = useState<BookingDraft>();
  const clear = useCallback(() => setDraft(undefined), []);

  const flow = useMemo<BookingDraftFlow>(() => ({ draft, save: setDraft, clear }), [draft, clear]);

  return <BookingDraftContext value={flow}>{children}</BookingDraftContext>;
};

export default BookingDraftProvider;
