# ColdLink API reference

The API contract, written as an OpenAPI 3.1 document in the YAML block below. Each issue that adds or changes an endpoint updates it in the same pull request. To view it in Swagger UI or Redocly, paste the block into a file.

## Conventions

- **Base path:** every endpoint is under `/api/v1`. JSON only.
- **Errors:** every error response has the shape `{ error: { code, message, details? } }`. The schema and the list of codes live in `packages/shared/src/errors.ts` (`errorResponseSchema`, `errorCodes`); the table below must match them.
- **Correlation ID:** send `X-Request-Id` to tag a request (1 to 128 characters from `A-Z a-z 0-9 . _ : -`). Anything else, or no header, gets a generated UUID. The response always echoes the ID in `X-Request-Id`, and every log line for the request carries it, so quote it when reporting a problem.
- **Lists:** a list response is `{ data: [...] }`, so a cursor can sit next to `data` later without changing the shape.
- **Pagination:** paginated lists take `limit` and `cursor` (PRD 8). The reference lists (`/crops`, `/crop-categories`) are not paginated: they are small, admin-managed reference data (22 crops, 7 categories) that a client loads whole. `GET /providers/mine` and `GET /bookings` are not paginated yet either (decisions 62, 85). `GET /providers/:id/bookings` and `GET /providers/:id/payouts` are: `limit` (1 to 50, default 20) and `cursor`, the `next_cursor` of the page before, which is null on the last page.
- **Caching:** the public reference endpoints send `Cache-Control: public` with a short `max-age` (5 minutes for crops and categories, 60 seconds for config). Responses for the signed-in user (`/me`, the owner's provider views, the farmer's bookings, the provider's booking actions) and the action link routes send `no-store`. Other responses, and every error, send none.
- **Rate limits:** limited routes send `RateLimit` and `RateLimit-Policy` headers, and `Retry-After` with a 429. The reference endpoints are not limited yet: they are cheap, cacheable reads. The auth routes are limited per IP (decision 56); `POST /auth/otp/request` is also limited per phone number, and its 429 adds `details.retry_after_seconds`. `POST /search` and `POST /bookings/quote` are each limited to 300 requests per IP per 15 minutes (decisions 74, 75). `GET` and `POST /actions/:token` share a limit of 60 requests per IP per 15 minutes (decision 101), as `GET` and `POST /delivery-actions/:token` do (decision 154).
- **Response schemas:** the Zod schemas for request and response bodies live in `packages/shared` (`cropCategoriesResponseSchema`, `cropsResponseSchema`, `publicConfigSchema`, `otpRequestBodySchema`, `otpRequestResponseSchema`, `otpVerifyBodySchema`, `sessionResponseSchema`, `userProfileSchema`, `updateProfileBodySchema`, `createProviderBodySchema`, `updateProviderBodySchema`, `publicProviderSchema`, `ownProviderSchema`, `ownProvidersResponseSchema`, `searchBodySchema`, `searchResponseSchema`, `bookingQuoteBodySchema`, `bookingQuoteSchema`, `createBookingBodySchema`, `farmerBookingSchema`, `farmerBookingsResponseSchema`, `cancelBookingBodySchema`, `cancelledBookingSchema`, `rateBookingBodySchema`, `bookingRatingSchema`, `initializePaymentBodySchema`, `initializedPaymentSchema`, `paymentVerificationSchema`, `rejectBookingBodySchema`, `providerBookingSchema`, `providerBookingRequestSchema`, `providerLinkActionBodySchema`, `providerLinkActionResultSchema`, `assignDeliveryBodySchema`, `adminDeliverySchema`, `partnerDeliveryLinkSchema`, `partnerDeliveryActionBodySchema`, `partnerDeliveryActionResultSchema`), for the web app to validate forms and parse responses with.
- **Phone numbers:** send them as people type them: `08031234567`, `8031234567`, `2348031234567` or `+2348031234567`, with or without spaces or hyphens. The API stores `+234` and ten digits, and accepts only mobile numbers (70x, 80x, 81x, 90x, 91x). `normalisePhone` and `phoneSchema` in `packages/shared` do the same in the browser. Responses never contain a full phone number but one: a farmer's booking that its facility has accepted has the facility's phone, so the farmer can call it. A profile has `phone_masked` (`+234803***4567`).

## Authentication

Sign-in is by phone and a 6-digit code sent by SMS (PRD 7.1; decisions 54 to 61).

1. `POST /auth/otp/request` with the phone number. The answer is the same whether or not the number has an account. The code expires in 10 minutes; a new request makes the previous code unusable.
2. `POST /auth/otp/verify` with the phone number and the code. The first verification of a number creates the account and needs `consent: true` (the privacy notice; PRD 10). The response holds an access token and the user's profile, and sets the refresh cookie.
3. Send the access token as `Authorization: Bearer <token>`. It lasts 15 minutes. Keep it in memory, never in `localStorage`.
4. When it expires (a 401 `unauthorized`), `POST /auth/refresh` with the cookie for a new access token. Each refresh replaces the refresh token; send one refresh at a time, because presenting a replaced token signs out every copy of the session.
5. `POST /auth/logout` ends the session and clears the cookie.

**Refresh cookie:** `coldlink_refresh`, `HttpOnly`, `Secure`, `Path=/api/v1/auth`, `Max-Age` 30 days (renewed on each refresh), and `SameSite` from `AUTH_COOKIE_SAME_SITE` (`Strict` by default). The browser sends it only to the auth routes. Cross-origin calls need `credentials: 'include'`; the API allows credentials for the origins in `CORS_ORIGINS` and refuses refresh and logout from any other origin.

**Development only:** with `NODE_ENV=development` and `SMS_PROVIDER=console`, `POST /auth/otp/request` also returns the code as `dev_code`, since the console provider sends no SMS. It is never returned in any other setup (decision 57).

| Code | Status | When |
|---|---|---|
| `bad_request` | 400 | The body is not valid JSON or cannot be read; or a photo upload is empty, not JPEG, PNG or WebP, or not the type its `Content-Type` claims. |
| `validation_failed` | 400 | Params, query or body fail validation. `details` lists every issue as `{ location, path, message }`. |
| `not_found` | 404 | No such route, or no such resource. |
| `conflict` | 409 | The request clashes with the resource's current state: a booking status change the state machine does not allow from its current status or for this actor (`details` names the booking, `from`, `to` and `actor_type`), a provider's answer after `provider_response_due_at`, a check-in before the start date (`details.start_date`), a fifth photo for a facility, or a quote or booking for more than the facility has free on those dates (`details` gives `provider_id` and `available_quantity`). |
| `payload_too_large` | 413 | The JSON body is over 100 kB, or a photo is over 5 MB. |
| `rate_limited` | 429 | Too many requests from this client, or too many codes for this phone number; retry after `Retry-After` seconds. |
| `unauthorized` | 401 | No access token, or it is invalid or expired, or its user is gone or inactive; or the refresh cookie is missing, expired, revoked or reused. Sign in or refresh. Access-token routes add `WWW-Authenticate: Bearer`. |
| `forbidden` | 403 | Signed in, but without a role the route needs, or changing a facility you neither own nor administer; or a refresh or logout from an origin outside `CORS_ORIGINS`. |
| `otp_invalid` | 400 | The code is wrong, expired, used, out of attempts, or there is none. Always the same message, so the cases cannot be told apart. |
| `consent_required` | 400 | The code was right, but creating the account (or using an account with no consent on record) needs `consent: true`. Send it again with consent and the same code. |
| `account_disabled` | 403 | The code was right, but the account has been deactivated. Refresh returns it too. |
| `handover_code_invalid` | 400 | The handover code entered on a delivery partner's update link is wrong. `details.handover_attempts_left` says how many tries the link still takes; at 0 it takes no more (decision 150). |
| `internal` | 500 | An unexpected error. The message is always generic; details are only in the server log, under the request ID. |

## Providers

A provider is a storage facility (PRD 5.3, 7.2; decisions 62 to 66).

- **Onboarding:** any signed-in user can `POST /providers`; the user gets the `provider` role. The facility starts `pending` and appears to farmers once an admin approves it, or at once when the platform does not require approval. The response's `verification_status` says which.
- **Two views:** `GET /providers/:id` is public and only finds `approved` facilities. It never shows a phone number or the owner. The owner's view, returned by every signed-in provider route, adds the masked notification numbers and the approval status.
- **Editing:** only the owner or an admin can `PATCH` a facility or change its photos; another provider gets 403. A price change applies to new bookings only: a booking keeps the prices it was made with.
- **Photos:** up to 4 per facility. Send one photo per `POST /providers/:id/photos` as the raw request body with its `Content-Type` (`image/jpeg`, `image/png` or `image/webp`), at most 5 MB; the file must really be that type. Remove one with `DELETE /providers/:id/photos/:photoId`. Each photo is `{ id, url }`, and the URL loads without a token.

## Search

`POST /search` finds storage for a crop near a point (PRD 6.8, 7.3; decisions 70 to 74).

- **Signing in is optional.** Anyone can search. Send the access token when there is one: the search is then logged against the user. A token that is sent must be valid; an expired one gets 401, so refresh and search again.
- **Quantity is in the facility's unit.** Send `capacity_unit` (`crates`, `kg` or `sqm`) with `quantity`; only facilities listed in that unit are returned.
- **Dates:** `start_date` defaults to today in Lagos, and may not be earlier. The period is `days` days, up to 365; the response gives `start_date` and `end_date` (the day the produce is collected, as on a booking).
- **What matches:** the facility is approved (or awaiting approval, when the platform does not require it), taking bookings, stores the crop's category, is listed in the unit, has `quantity` free on every day of the period, and is within `search_default_radius_km`. If none is, the search is retried once within `search_max_radius_km` and the response has `expanded_radius: true`. An empty `data` after that means nothing was found; `radius_km` says how far was searched.
- **Order:** nearest first, by the distance shown (to 0.1 km); facilities at the same distance, the higher rated first.
- **Prices** are estimates for this quantity and period at today's prices: `total_estimate_kobo` is the storage subtotal plus the service fee, before any delivery, and `deposit_kobo` is what is paid online when booking. `POST /bookings/quote` gives the exact figures.
- Every search is logged for demand analytics, including those that find nothing.

## Bookings

`POST /bookings/quote` prices a booking before it is made (PRD 6.1, 7.4; decisions 75, 76). It writes nothing and holds no space, so the price and free capacity can change before the booking.

- **Signing in is optional**, as for search.
- **Send** the facility's `provider_id`, `quantity` in the facility's `capacity_unit` (whole crates), `days`, and optionally `start_date` (today in Lagos by default, never earlier).
- **What can be quoted:** the facilities search would show that are taking bookings. Any other id is a 404. A `capacity_unit` other than the facility's, or fewer `days` than its `min_storage_days`, is a 400 on that field.
- **Capacity:** if less than `quantity` is free on any day of the period, the answer is 409 `conflict` with `details.available_quantity`.
- **Prices:** `storage_subtotal_kobo` is split into `deposit_kobo` (paid online) and `balance_due_kobo` (paid at the facility). `total_charged_online_kobo` is the deposit plus `service_fee_kobo` plus `delivery_fee_kobo`, the fee of the inbound delivery asked for, or 0.
- **An inbound delivery** can be priced with the booking (decision 146): send `delivery: { location, load_quantity, load_unit }`, the farmer's point and the load. The answer's `delivery` is its quote, as `POST /deliveries/quote` gives it (below), and is null without one.

The farmer's own bookings (PRD 5.5, 6.3, 6.6, 6.7, 7.4, 7.8; decisions 82 to 86, 126 to 128) need a signed-in user with the `farmer` role; any other role gets 403.

- **`POST /bookings`** takes the quote's body plus `crop_id`, and answers with the same 400s, 404 and 409 as the quote. The facility must store the crop's category (otherwise 400 on `crop_id`). On success it is 201 with the booking in `payment_pending`, holding the space until `payment_expires_at`; pay before then, or the booking expires and the space is freed. Two requests for the last space are handled one after the other, so only one gets it.
- **Prices are fixed when booking:** every price, rate and fee is copied onto the booking, so a later change to the facility's price or the platform's rates never changes it.
- **`delivery`** (optional) asks for an inbound delivery with the booking (PRD 7.7; decisions 140 to 142): `address_text` and `location` (where the load is picked up), `contact_phone` (a Nigerian mobile number, as typed) and an optional `contact_name` for the person there, `load_description`, `load_quantity` and `load_unit` (`crates`, `kg` or `sqm`; whole crates), and `scheduled_for`, a day from today to `start_date` on the Lagos calendar (otherwise 400 on `delivery.scheduled_for`). The fee is worked out by the API, never taken from the body, and is the booking's `delivery_fee_kobo`, added to `total_charged_online_kobo`, which is what Paystack charges. The delivery is created `requested` and becomes live once the booking is paid.
- **`presale`** (optional) opts in to presale (PRD 5.11, 7.10; decisions 161, 162): `unit_price_kobo` (whole kobo, more than 0 and at most ₦10,000,000), `quantity` (more than 0, at most 3 decimal places, whole unless the unit is `kg`) and `unit`, one of `crate`, `basket`, `bag`, `kg`, `tuber`, `bunch` and `piece`. Any other field, a title or status say, is 400. It changes no price, so the quote takes no `presale`. The listing is created `draft` in the same transaction, with the farmer, facility and crop copied from the booking, the crop's name as its title and `available_from` the booking's `end_date`. When the booking is rejected, expires, is cancelled or is a no-show, its draft listing is `cancelled` in the same transaction. Nothing can be listed or changed after booking yet.
- **`GET /bookings`** lists the farmer's bookings, newest first, with what a list needs: code, status, dates, quantity, facility name and LGA, crop and the amounts. **`GET /bookings/:id`** gives one in full. Another farmer's booking is the same 404 as an unknown id.
- **The full booking** (from `GET /bookings/:id`, `POST /bookings` and the cancellation) also has `status_history`, each status the booking has entered and when, oldest first, never who moved it; `provider.phone`, the facility's phone in full once it has accepted (`confirmed`, `in_storage` or `completed`) and null before or otherwise; and `cancellation`, what cancelling now would do: `{ allowed: false }`, or `{ allowed: true, refund_kobo, deposit_refund_ends_at }` with the refund the cancellation would make at that moment and, once confirmed, the last moment it still refunds the deposit.
- **`POST /bookings/:id/cancel`**, with an optional `reason` (the body may be left out), cancels a booking awaiting the provider (`pending_provider`) or confirmed. The response adds `refund_kobo`, what the policy refunds of the online payment: all of it before the provider accepts; after that, the deposit (not the service fee) if it is at least `farmer_free_cancel_hours` before 00:00 in Lagos on `start_date`; nothing later. Any other status is 409 `conflict`, including `payment_pending`: an unpaid booking is not cancelled, it expires. `refund_kobo` and the preview's `refund_kobo` also count the fee of each paid delivery the cancellation cancels, which is refunded in full (decision 144). The refund itself is made separately.
- **The full booking** also has `rating`: null, or the farmer's `{ stars, comment, created_at }` once they have rated it. A booking can be rated when it is `completed` and its `rating` is null (`canRateBooking` in `packages/shared`).
- **The full booking** also has `deliveries`, the booking's deliveries newest first, each `{ id, direction, status, paid, scheduled_for, fee_kobo }` (decision 156). An unpaid request that was cancelled or replaced is left out; a paid one that was cancelled stays. The rest of a delivery is in `GET /deliveries/:id`.
- **The full booking** also has `listing`: null, or the presale listing's `{ unit_price_kobo, quantity, unit, status, available_from }`. No other route returns a listing: not the list, search, the provider's views or anything public (decision 162).
- **`POST /bookings/:id/rating`**, with `stars` (a whole number from 1 to 5) and an optional `comment` (trimmed, at most 500 characters; a blank one is stored as null), rates the facility for a `completed` booking, once. It answers 201 with the full booking, `rating` included, and the facility's `avg_rating` and `rating_count` are recomputed from all its ratings. A booking that is not `completed` is 409 `conflict` with `details.status`; one already rated is 409, including when two ratings arrive at once. Another farmer's booking is the same 404 as an unknown id. Ratings cannot be changed or deleted.
- The farmer's view never has the commission, its rate or the provider's payout.

The provider's actions (PRD 6.4, 6.5, 7.2; decisions 97 to 100) move a booking for its facility's owner. Accept and reject are open to the `provider` and `admin` roles, check-in and collect to `provider` only; any other role gets 403. A booking at another provider's facility is the same 404 as an unknown id. Each answers with the provider's view of the booking (`providerBookingSchema`): code, status, facility, crop, quantity, dates, `balance_due_kobo` (collected at the facility), `payout_kobo` (what ColdLink pays the facility: the deposit less the commission) and the deadline and check-in times. It never has the farmer's phone or name.

- **`POST /bookings/:id/accept`** confirms a `pending_provider` booking. **`POST /bookings/:id/reject`**, with an optional `reason` (1 to 500 characters; the body may be left out), rejects it, and the farmer is refunded everything paid online automatically. Both are 409 once `provider_response_due_at` has passed: the booking then expires and is refunded. An admin may accept or reject any booking.
- **`POST /bookings/:id/check-in`** moves a `confirmed` booking to `in_storage`, from 00:00 in Lagos on `start_date` (earlier is 409), and records the payout owed to the facility.
- **`POST /bookings/:id/collect`** moves an `in_storage` booking to `completed`. The farmer pays `balance_due_kobo` at the facility; ColdLink does not process it.
- Any other status is the state machine's 409 `conflict`.

The provider's reads (PRD 7.2, 9.5; decisions 117 to 120) are for the facility's owner and for admins; any other role gets 403. Another provider's facility is the same 404 `not_found` as an unknown id, and every answer, errors included, sends `Cache-Control: no-store`. They list only bookings the facility has been asked about, that is, paid ones: an unpaid hold, running or lapsed, is in none of them. Every booking in them is a `providerBookingSchema`, with no farmer field.

- **`GET /providers/:id/dashboard`** (`providerDashboardSchema`): `occupancy`, the space booked today in Lagos (`used` of `total`, in the facility's `capacity_unit`), counting held, waiting, confirmed and stored bookings as availability does; `requests`, `upcoming` and `in_storage`, each a `count` and its first five `items`, in the order of the list below; and `earnings`, the sums of the facility's payouts `owed_kobo` and `paid_kobo`.
- **`GET /providers/:id/bookings?group=`** (`providerBookingsResponseSchema`): `requests` (`pending_provider`, soonest `provider_response_due_at` first), `upcoming` (`confirmed`, soonest `start_date` first), `in_storage` (soonest `end_date` first) or `past` (`completed`, `rejected`, `expired`, `cancelled` and `no_show`, latest `start_date` first). Ties go by id. Paginated with `limit` and `cursor`; a cursor that is not one of the facility's bookings gives an empty page.
- **`GET /providers/:id/bookings/:bookingId`** (`providerBookingDetailSchema`): the booking with `status_history`, as for the farmer's full booking. A booking of another facility, or one this facility was never asked about, is 404.
- **`GET /providers/:id/payouts?status=`** (`providerPayoutsResponseSchema`): the facility's payouts, newest `created_at` (check-in) first, ties by id, `owed` or `paid` only when `status` is given. Each has `amount_kobo`, `status`, `created_at`, `paid_at` and `reference` (null while owed) and the booking's id, code, crop and dates; never who recorded the payment, and nothing about the farmer. `earnings` is the sums of every payout of the facility, whatever the filter, as on the dashboard. Paginated with `limit` and `cursor` as the bookings list is.

## Deliveries

A farmer can have produce carried to the facility (inbound) or back from it (outbound) by a partner (PRD 7.7; decisions 138 to 146). A request names the farmer's end of the trip: where the load is picked up for an inbound delivery, and where it is dropped off for an outbound one; the facility is the other end.

- **Prices:** the distance is the straight line between the two points × `road_distance_factor`, to 0.1 km (`distance_km`). The fee is `max(delivery_min_fee_kobo, delivery_base_fee_kobo + delivery_per_km_kobo × distance_km)`, the per-km part rounded half up to the kobo. The vehicle (`bike` below `delivery_vehicle_bands`' threshold for the load's unit, `van` at or above it) is chosen by the load. The farmer is never shown the partner's payout or ColdLink's margin.
- **When it can be scheduled** (`scheduled_for`, a date on the Lagos calendar): inbound from today to the booking's `start_date`; outbound from today, or `start_date` if later, to `end_date`, the day the produce must be collected, both days included. A day outside the window is 400 on `scheduled_for`; a window that has closed is 409.
- **`POST /deliveries/quote`** prices a delivery and writes nothing. It is open as `POST /bookings/quote` is, with the same rate limit. Send `direction`, `location`, `load_quantity` and `load_unit`, and either `booking_id` for one of the signed-in farmer's bookings (anyone else's, or no sign-in, is the same 404 as an unknown id) or, before booking, `provider_id` with an optional `start_date` (inbound only). It answers `direction`, `distance_km`, `vehicle_type`, `fee_kobo`, and `earliest_date` and `latest_date`, the window. A booking that does not take that delivery now is 409.

The farmer's own deliveries need a signed-in user with the `farmer` role (403 otherwise). Another farmer's delivery or booking is the same 404 as an unknown id. Every answer sends `Cache-Control: no-store`, and the routes are rate limited per IP.

- **`POST /deliveries`** asks for a delivery after booking: `booking_id`, `direction` and the delivery's details as for `POST /bookings`. An inbound delivery needs a `confirmed` booking, an outbound one a `confirmed` or `in_storage` booking (409 otherwise). It answers 201 with the delivery, `requested` and unpaid (`paid: false`); pay it with `POST /payments/initialize` and `{ delivery_request_id }`. A booking has at most one paid delivery in each direction that is neither cancelled nor failed: a second is 409 with `details.delivery_request_id`. An unpaid request in the same direction is replaced, that is cancelled, by the new one. Unpaid requests do not expire on a timer: one can no longer be paid once its day or its booking no longer allows it.
- **`GET /deliveries/:id`** gives the farmer's view (`farmerDeliverySchema`): the status, `paid`, both ends with their points, the masked contact number (`contact_phone_masked`), the load, `distance_km`, `vehicle_type`, `fee_kobo`, `scheduled_for`, the 4-digit `handover_code`, which the farmer passes to whoever receives the load, the partner's times, and `cancellation`: `{ allowed: false }` or `{ allowed: true, refund_kobo }`.
- **`POST /deliveries/:id/cancel`** cancels a delivery that has not been picked up (`requested`, `assigned` or `accepted`; 409 otherwise). A delivery asked for with a booking that is still awaiting payment cannot be cancelled on its own (409): it goes with the booking. The answer adds `refund_kobo`: the whole fee if it was paid, refunded against the delivery's own charge, or as a part refund of the booking's charge if it was paid with the booking; 0 if it was not paid. Admins are alerted of every paid delivery cancelled, and a partner who had the job is texted that it is off.
- **When the booking ends** (rejected, expired, cancelled or a no-show), its deliveries not yet delivered are cancelled with it, and each paid one is refunded its fee once, on top of whatever the booking's own refund is.

## Action links

The provider's `booking_received` SMS carries a link that answers a booking without signing in (PRD 5.13, 7.6; decisions 98, 101, 104). The token in it is single use and lasts 12 hours. One link offers both accept and reject. The link is `WEB_APP_URL` + `/a/<token>` (`providerActionPath` in `packages/shared`), a page of the web app that calls the two routes below with the token.

- **`GET /actions/:token`** shows what the provider needs to decide (`providerBookingRequestSchema`): the booking code, facility name, crop, quantity and unit, dates, payout and the deadline to answer (`response_due_at`, the booking's `provider_response_due_at`). Never the farmer's name or phone. Opening it does not use it.
- **`POST /actions/:token`** with `{ "action": "accept" }` or `{ "action": "reject" }` answers the booking as the facility's owner and uses the link. It answers `{ status }`, `confirmed` or `rejected`. The same 409s as `POST /bookings/:id/accept` apply, and leave the link usable: a booking already answered from the dashboard, or past its deadline.
- **A link that is unknown, used or expired** is always the same 404, "This link has expired or has already been used", for both routes.
- The token is never written to the request log.

## Delivery partner links

An admin assigns a paid delivery to a partner, who answers and updates it through SMS links without signing in (PRD 7.7 steps 4 and 5; decisions 147 to 155).

- **`POST /admin/deliveries/:id/assign`** (`admin` role, 403 otherwise) with `{ "partner_id" }` assigns a delivery that is paid, `requested` and neither cancelled nor failed, or reassigns one still `assigned`, and answers the admin view (`adminDeliverySchema`). The partner must be active and have the delivery's `vehicle_type` (400 on `partner_id` otherwise). A partner whose coverage LGAs leave out the facility's is still assigned, with `partner.covers_facility_lga: false`. Any other status, or an unpaid delivery, is 409. A reassignment ends the old partner's link and texts them that the job is off. The partner gets `delivery_job` with an accept link, `WEB_APP_URL` + `/d/<token>` (`deliveryActionPath`), valid to the end of the delivery's day in Lagos and for at least 12 hours.
- **`GET /delivery-actions/:token`** answers `{ link, job }`: `link` is `accept` or `update`, and `job` (`partnerDeliveryJobSchema`) has the booking code, day, the facility's name and LGA, the load, vehicle, distance, the partner's payout and `handover_attempts_left`. The farmer's address, the facility's address and the contact's name and phone are there only while the job is `accepted` or `picked_up`. Never the farmer's fee, ColdLink's margin, the handover code or the booking's money. Opening it does not use it.
- **`POST /delivery-actions/:token`** answers `{ outcome, job }`. With the accept link: `{ "action": "accept" }`, or `{ "action": "decline" }`, which puts the job back to `requested`, alerts admins and answers `job: null`. Accepting texts the partner an update link, valid to the end of the day after the delivery's day. With the update link: `{ "action": "picked_up" }`, then `{ "action": "delivered", "handover_code": "0427" }`. The farmer is texted on acceptance, on pickup (with the handover code, which the farmer passes to whoever receives the load) and on delivery. A move the job's status does not allow is 409 with `details.status`.
- **A wrong handover code** is 400 `handover_code_invalid` with `details.handover_attempts_left`. After 5 wrong codes the link takes no more, the right one included (409, `details.handover_attempts_left: 0`), and admins are alerted.
- **A link that is unknown, used, expired, given to another partner, or used for the other link's step** is the same 404 as the provider's link. The token is never written to the request log.

## Payments

A farmer pays a booking's `total_charged_online_kobo` through Paystack checkout (PRD 6.4, 7.5; decisions 90 to 96). The API holds the secret key; the browser only ever sees Paystack's checkout page.

- **`POST /payments/initialize`** (farmer only) takes `{ booking_id }` for the farmer's own booking, or `{ delivery_request_id }` for a delivery they asked for after booking, and answers `{ authorization_url, reference }`. Send the farmer to `authorization_url`. The amount is the booking's, never the client's, and checkout offers the channels in `app_config.paystack_channels`. The booking must be `payment_pending` with its hold (`payment_expires_at`) still running, otherwise 409 `conflict`; another farmer's booking is the same 404 as an unknown one. Calling it again while the payment is open returns the same page and reference. A delivery is charged its `fee_kobo`, and must be `requested`, unpaid, and still payable: its booking still takes that delivery and its day is still in the window (409 otherwise; decision 143).
- **After checkout** Paystack sends the farmer to the web app's `/payment/return` with `?reference=`. **`GET /payments/:reference/verify`** (farmer only, own payment, 404 otherwise) asks Paystack for the charge and, if it is paid, confirms it as the webhook would. It answers `{ reference, payment_status, booking_id, booking_status, delivery_request_id }`, the last null for a booking's own charge: `success` and `pending_provider` once confirmed; `initiated` and `payment_pending` while Paystack does not report it paid; `refunded` if it came too late (below). A charge whose amount or currency is not the booking's is 409. In development this is the only way a payment is confirmed, since Paystack cannot reach localhost.
- **`POST /webhooks/paystack`** is Paystack's. It needs `x-paystack-signature`, the HMAC-SHA512 of the raw body with the secret key; a missing or wrong one is 401. Any signed event is answered 200, including a replay, which changes nothing; only `charge.success` is acted on.
- **When a payment is confirmed** the booking moves to `pending_provider`, and the provider has `provider_response_minutes` from then to answer (`provider_response_due_at`); a delivery asked for with the booking is paid with it. A delivery's own charge changes no booking: the delivery becomes paid, and live.
- **A late payment** is refunded in full and the booking is left as it is: when the booking is no longer `payment_pending`, or its hold lapsed and its space has since been booked. If the hold lapsed but the space is still free, the payment is taken as usual. A delivery's charge is late, and refunded in full, when the delivery was cancelled meanwhile (with its booking, say) or can no longer be paid for.
- **Refunds** are made automatically after a rejection, a provider who does not answer in time, and a cancellation: the policy's `refund_kobo` for the farmer's own (no refund when it is 0), everything paid online for anyone else's. A delivery fee paid with the booking is not part of that refund: each delivery cancelled refunds its own fee, once, so a charge can carry two refunds that add up to it. A refund Paystack refuses is recorded to be retried; the booking's change stands.

## OpenAPI

```yaml
openapi: 3.1.0
info:
  title: ColdLink API
  version: 0.0.0
servers:
  - url: /api/v1
paths:
  /health:
    get:
      operationId: getHealth
      summary: Health check
      description: >-
        Reports whether the API is running and can reach the database, checked with a trivial
        query that gives up after 2 seconds. Never fails with a 500 because the database is down.
      tags: [System]
      responses:
        '200':
          description: The API is running and the database answered.
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Health'
              example: { status: ok, version: 0.0.0, database: up }
        '503':
          description: The API is running but the database did not answer in time or failed.
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Health'
              example: { status: degraded, version: 0.0.0, database: down }
  /crop-categories:
    get:
      operationId: listCropCategories
      summary: List crop categories
      description: >-
        Every crop category, alphabetically by name with the catch-all `other` last. Not
        paginated. Search matches providers to crops by category (PRD 5.4).
      tags: [Reference]
      responses:
        '200':
          description: All categories.
          headers:
            Cache-Control:
              $ref: '#/components/headers/ReferenceCacheControl'
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
          content:
            application/json:
              schema:
                type: object
                required: [data]
                properties:
                  data:
                    type: array
                    items:
                      $ref: '#/components/schemas/CropCategory'
              example:
                data:
                  - { id: ebf0acc5-bd55-43b3-a3a5-ed3e4e595019, slug: dairy, name: Dairy }
                  - { id: c0799a4b-ee12-4a3a-baf8-91ae18230ac1, slug: fish, name: Fish }
                  - { id: db3f82c1-0f01-4bad-95cb-a388ea1002d0, slug: other, name: Other }
        '500':
          $ref: '#/components/responses/Internal'
  /crops:
    get:
      operationId: listCrops
      summary: List crops
      description: >-
        Every crop, ordered by category (as in /crop-categories), then by name, with each
        category's generic "Other ..." crop last. Not paginated.
      tags: [Reference]
      parameters:
        - name: category
          in: query
          required: false
          description: Only crops in the category with this slug. An unknown slug is a 400.
          schema:
            type: string
          example: tubers
      responses:
        '200':
          description: All crops, or the crops in one category.
          headers:
            Cache-Control:
              $ref: '#/components/headers/ReferenceCacheControl'
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
          content:
            application/json:
              schema:
                type: object
                required: [data]
                properties:
                  data:
                    type: array
                    items:
                      $ref: '#/components/schemas/Crop'
              example:
                data:
                  - id: edf7f96a-8f75-4372-886b-23b94639be20
                    name: Cassava
                    local_names: [ege, gbaguda]
                    category_id: facbfc5b-ba4d-44f6-8953-81866964c721
                    category_slug: tubers
                  - id: e73b98df-0488-4fff-8812-473a9bd17c1c
                    name: Yam
                    local_names: [isu]
                    category_id: facbfc5b-ba4d-44f6-8953-81866964c721
                    category_slug: tubers
                  - id: 7abe6db2-6c90-4125-be1c-ce0e9e31a018
                    name: Other tubers
                    local_names: []
                    category_id: facbfc5b-ba4d-44f6-8953-81866964c721
                    category_slug: tubers
        '400':
          description: '`category` is not a known slug, is empty or is given more than once.'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
              example:
                error:
                  code: validation_failed
                  message: Some fields are missing or invalid
                  details:
                    - location: query
                      path: category
                      message: >-
                        Unknown crop category. Use one of: dairy, fish, fruits, meat_poultry,
                        tubers, vegetables, other
        '500':
          $ref: '#/components/responses/Internal'
  /config/public:
    get:
      operationId: getPublicConfig
      summary: Public configuration
      description: >-
        The app_config values clients need: the search radius limits, the service fee and deposit
        share for showing a price before a quote, and the free cancellation window. Only these
        keys are returned; every other key, including any added later, stays private (decision
        48). Values come from the API's 60-second config cache.
      tags: [Reference]
      responses:
        '200':
          description: The public config values.
          headers:
            Cache-Control:
              description: Always `public, max-age=60`.
              schema:
                type: string
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PublicConfig'
              example:
                search_default_radius_km: 25
                search_max_radius_km: 100
                service_fee_kobo: 0
                deposit_percent: 0.3
                farmer_free_cancel_hours: 24
        '500':
          $ref: '#/components/responses/Internal'
  /auth/otp/request:
    post:
      operationId: requestOtp
      summary: Send a sign-in code
      description: >-
        Sends a 6-digit code by SMS to the number, valid for 10 minutes, and makes any earlier code
        for it unusable. The response is the same whether or not the number has an account. The SMS
        is sent after the response, so a 200 means the code was issued, not that the SMS arrived.
        Limited per IP (30 per 15 minutes) and per number (one every 60 seconds, 5 an hour, 10 a
        day).
      tags: [Auth]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/OtpRequest'
            example: { phone: 0803 123 4567 }
      responses:
        '200':
          description: The code was issued.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/OtpRequestResponse'
              example: { expires_in_seconds: 600, resend_after_seconds: 60 }
        '400':
          description: '`phone` is not a Nigerian mobile number.'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
              example:
                error:
                  code: validation_failed
                  message: Some fields are missing or invalid
                  details:
                    - location: body
                      path: phone
                      message: Enter a Nigerian mobile number, like 0803 123 4567
        '429':
          description: Too many requests from this IP, or too many codes for this number.
          headers:
            Retry-After:
              schema:
                type: integer
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
              example:
                error:
                  code: rate_limited
                  message: Too many codes for this number. Wait a little, then try again.
                  details: { retry_after_seconds: 42 }
        '500':
          $ref: '#/components/responses/Internal'
  /auth/otp/verify:
    post:
      operationId: verifyOtp
      summary: Sign in with a code
      description: >-
        Checks the code against the latest live code for the number. A wrong code counts against
        it; after 5 it is dead. On success the code is used up, the account is created if this is
        the number's first sign-in (with a random 7-digit ColdLink ID and the farmer role), the
        login is recorded, and the refresh cookie is set. While app_config otp_required is off, a
        number with no account may leave out `code` (decision 58); an existing account always needs
        it. Limited per IP (60 per 15 minutes).
      tags: [Auth]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/OtpVerify'
            example: { phone: '08031234567', code: '482913', consent: true }
      responses:
        '200':
          description: Signed in.
          headers:
            Set-Cookie:
              $ref: '#/components/headers/RefreshCookie'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Session'
        '400':
          description: >-
            `otp_invalid` for a wrong, expired, used, exhausted or missing code (one message for
            all), `consent_required` when the account would be created without consent, or
            `validation_failed`.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
              examples:
                otpInvalid:
                  value:
                    error:
                      code: otp_invalid
                      message: That code is wrong or has expired. Check the SMS or ask for a new code.
                consentRequired:
                  value:
                    error:
                      code: consent_required
                      message: To create your account, agree to the ColdLink privacy notice.
        '403':
          description: The account is deactivated.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
              example:
                error:
                  code: account_disabled
                  message: This account is turned off. Contact ColdLink support.
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /auth/refresh:
    post:
      operationId: refreshSession
      summary: Get a new access token
      description: >-
        Swaps the refresh cookie for a new one (another 30 days) and returns a new access token.
        A refresh token that was already swapped is a copy: the whole session is revoked and every
        holder must sign in again. Refused from an origin outside CORS_ORIGINS. Limited per IP (120
        per 15 minutes, shared with logout).
      tags: [Auth]
      security:
        - refreshCookie: []
      responses:
        '200':
          description: A new session; `is_new_user` is always false.
          headers:
            Set-Cookie:
              $ref: '#/components/headers/RefreshCookie'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Session'
        '401':
          description: No cookie, or an unknown, expired, revoked or reused token. The cookie is cleared.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
              example:
                error:
                  code: unauthorized
                  message: Your session has ended. Sign in again.
        '403':
          description: '`account_disabled`, or `forbidden` for an origin outside CORS_ORIGINS.'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Error'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /auth/logout:
    post:
      operationId: logout
      summary: Sign out
      description: >-
        Revokes the session the refresh cookie belongs to, on every copy, and clears the cookie.
        Succeeds with no cookie too. Refused from an origin outside CORS_ORIGINS.
      tags: [Auth]
      security:
        - refreshCookie: []
      responses:
        '204':
          description: Signed out; the cookie is cleared.
        '403':
          $ref: '#/components/responses/Forbidden'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /me:
    get:
      operationId: getMe
      summary: The signed-in user's profile
      tags: [Profile]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The profile.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/UserProfile'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '500':
          $ref: '#/components/responses/Internal'
    patch:
      operationId: updateMe
      summary: Update the signed-in user's profile
      description: >-
        Changes any of the listed fields; send null to clear one. home_lat and home_lng go
        together. Any other field, such as phone or roles, is a 400.
      tags: [Profile]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/ProfileUpdate'
            example:
              full_name: Adebayo Ogunleye
              preferred_channel: whatsapp
              home_lga: Ibadan North
              home_lat: 7.4352
              home_lng: 3.9133
      responses:
        '200':
          description: The updated profile.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/UserProfile'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '500':
          $ref: '#/components/responses/Internal'
  /providers:
    post:
      operationId: createProvider
      summary: Onboard a storage facility
      description: >-
        Creates a facility owned by the signed-in user and gives them the provider role. It starts
        pending, or approved when app_config require_provider_approval is false. phone, where
        booking SMS go, defaults to the owner's own number.
      tags: [Providers]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/ProviderCreate'
            example:
              display_name: Bodija Cold Room
              facility_type: cold_room
              address_text: 12 Bodija Market Road
              landmark: Opposite the new market gate
              lga: Ibadan North
              lat: 7.4352
              lng: 3.9133
              capacity_total: 40
              capacity_unit: sqm
              price_per_unit_per_day_kobo: 225800
              has_backup_power: solar
              category_ids: [0b8f6a3e-2d4c-4b1a-9e7f-3c5d2a1b0e9f]
      responses:
        '201':
          description: The new facility, in the owner's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/OwnProvider'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/mine:
    get:
      operationId: listMyProviders
      summary: The signed-in user's facilities
      description: Every facility the user owns, in any status, oldest first. Not paginated.
      tags: [Providers]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The facilities, in the owner's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                type: object
                required: [data]
                additionalProperties: false
                properties:
                  data:
                    type: array
                    items:
                      $ref: '#/components/schemas/OwnProvider'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
    get:
      operationId: getProvider
      summary: A facility, as farmers see it
      description: >-
        Approved facilities only; any other status is a 404, the same as an unknown id. No phone
        numbers or owner fields.
      tags: [Providers]
      responses:
        '200':
          description: The facility.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PublicProvider'
        '400':
          $ref: '#/components/responses/BadRequest'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
    patch:
      operationId: updateProvider
      summary: Edit a facility
      description: >-
        The owner or an admin only. Changes any of the listed fields; send null to clear an
        optional one. lat and lng go together, and category_ids replaces the whole set. A price
        change applies to new bookings only. Approval status, ratings, the owner and photos cannot
        be changed here.
      tags: [Providers]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/ProviderUpdate'
            example:
              price_per_unit_per_day_kobo: 250000
              is_accepting_bookings: false
      responses:
        '200':
          description: The updated facility, in the owner's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/OwnProvider'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}/photos:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
    post:
      operationId: addProviderPhoto
      summary: Add a facility photo
      description: >-
        The owner or an admin only. One photo as the raw body, at most 5 MB; the file must be the
        type its Content-Type names. At most 4 photos per facility.
      tags: [Providers]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          image/jpeg:
            schema:
              type: string
              format: binary
          image/png:
            schema:
              type: string
              format: binary
          image/webp:
            schema:
              type: string
              format: binary
      responses:
        '201':
          description: The facility with the new photo last.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/OwnProvider'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}/photos/{photoId}:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
      - name: photoId
        in: path
        required: true
        description: The photo's id from the facility's photos.
        schema:
          type: string
          pattern: '^[0-9a-f-]{36}\.(jpg|png|webp)$'
    delete:
      operationId: removeProviderPhoto
      summary: Remove a facility photo
      description: The owner or an admin only.
      tags: [Providers]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The facility without the photo.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/OwnProvider'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}/dashboard:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
    get:
      operationId: getProviderDashboard
      summary: The facility's dashboard
      description: >-
        For the facility's owner and admins; another provider's facility is the same 404 as an
        unknown id. Today's occupancy in Lagos, the first five requests, upcoming and stored
        bookings with their counts, and the payouts owed and paid.
      tags: [Providers]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The dashboard.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderDashboard'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}/bookings:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
    get:
      operationId: listProviderBookings
      summary: One group of the facility's bookings
      description: >-
        For the facility's owner and admins. Only bookings the facility was asked about (paid
        ones). requests by the soonest deadline, upcoming by start date, in_storage by end date,
        past by the latest start date; ties by id.
      tags: [Providers]
      security:
        - bearerAuth: []
      parameters:
        - name: group
          in: query
          required: true
          schema:
            type: string
            enum: [requests, upcoming, in_storage, past]
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 50
            default: 20
        - name: cursor
          in: query
          required: false
          description: The next_cursor of the page before.
          schema:
            type: string
            format: uuid
      responses:
        '200':
          description: One page of the group.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                type: object
                required: [data, next_cursor]
                additionalProperties: false
                properties:
                  data:
                    type: array
                    items:
                      $ref: '#/components/schemas/ProviderBooking'
                  next_cursor:
                    type: [string, 'null']
                    format: uuid
                    description: Null on the last page.
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}/bookings/{bookingId}:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
      - name: bookingId
        in: path
        required: true
        schema:
          type: string
          format: uuid
    get:
      operationId: getProviderBooking
      summary: One of the facility's bookings, with its history
      description: >-
        For the facility's owner and admins. A booking of another facility, or one this facility
        was never asked about, is 404.
      tags: [Providers]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The booking, in the provider's view, with its status history.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderBookingDetail'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /providers/{id}/payouts:
    parameters:
      - $ref: '#/components/parameters/ProviderId'
    get:
      operationId: listProviderPayouts
      summary: The facility's payouts and its earnings
      description: >-
        For the facility's owner and admins; another provider's facility is the same 404 as an
        unknown id. Newest first by when each became owed, ties by id. earnings sums every payout,
        whatever the status filter.
      tags: [Providers]
      security:
        - bearerAuth: []
      parameters:
        - name: status
          in: query
          required: false
          schema:
            type: string
            enum: [owed, paid]
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 50
            default: 20
        - name: cursor
          in: query
          required: false
          description: The next_cursor of the page before.
          schema:
            type: string
            format: uuid
      responses:
        '200':
          description: One page of payouts, and the totals.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                type: object
                required: [data, next_cursor, earnings]
                additionalProperties: false
                properties:
                  data:
                    type: array
                    items:
                      $ref: '#/components/schemas/ProviderPayout'
                  next_cursor:
                    type: [string, 'null']
                    format: uuid
                    description: Null on the last page.
                  earnings:
                    $ref: '#/components/schemas/ProviderEarnings'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /search:
    post:
      operationId: search
      summary: Find storage near a point
      description: >-
        Open to everyone; with a valid access token the search is logged against the user. Hard
        filters, order and the expanded-radius retry are described in the Search section. Rate
        limited per IP.
      tags: [Search]
      security:
        - {}
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/SearchRequest'
            example:
              lat: 7.3775
              lng: 3.947
              crop_id: 0b8f6a3e-2d4c-4b1a-9e7f-3c5d2a1b0e9f
              quantity: 20
              capacity_unit: crates
              days: 14
      responses:
        '200':
          description: >-
            Matching facilities, nearest first. Empty when nothing matches even at the maximum
            radius.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/SearchResponse'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/quote:
    post:
      operationId: quoteBooking
      summary: Price a booking
      description: >-
        Open to everyone; writes nothing. Only facilities search would show can be quoted. Rate
        limited per IP.
      tags: [Bookings]
      security:
        - {}
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/BookingQuoteRequest'
            example:
              provider_id: 0b8f6a3e-2d4c-4b1a-9e7f-3c5d2a1b0e9f
              quantity: 2
              capacity_unit: sqm
              days: 30
      responses:
        '200':
          description: The price for this quantity and period at the facility's current price.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/BookingQuote'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings:
    post:
      operationId: createBooking
      summary: Book storage
      description: >-
        Farmers only. Locks the facility, checks it again as the quote does, and holds the space
        in payment_pending until payment_expires_at.
      tags: [Bookings]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/BookingCreateRequest'
            example:
              provider_id: 0b8f6a3e-2d4c-4b1a-9e7f-3c5d2a1b0e9f
              crop_id: 6d1f0c2a-8e3b-4f5a-9c7d-1b2e3f4a5b6c
              quantity: 2
              capacity_unit: sqm
              days: 30
      responses:
        '201':
          description: The booking, in the farmer's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/FarmerBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
    get:
      operationId: listMyBookings
      summary: The signed-in farmer's bookings
      description: Newest first, ties broken by id. Not paginated.
      tags: [Bookings]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The bookings.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                type: object
                required: [data]
                additionalProperties: false
                properties:
                  data:
                    type: array
                    items:
                      allOf:
                        - $ref: '#/components/schemas/FarmerBookingSummary'
                      unevaluatedProperties: false
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    get:
      operationId: getMyBooking
      summary: One of the signed-in farmer's bookings
      description: Another farmer's booking is a 404, as an unknown id is.
      tags: [Bookings]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The booking, in the farmer's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/FarmerBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}/cancel:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    post:
      operationId: cancelMyBooking
      summary: Cancel one of the signed-in farmer's bookings
      description: >-
        From pending_provider or confirmed only; any other status, payment_pending included, is
        409. The refund is worked out under PRD 6.6 and returned, and made separately.
      tags: [Bookings]
      security:
        - bearerAuth: []
      requestBody:
        required: false
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CancelBookingRequest'
      responses:
        '200':
          description: The cancelled booking and its refund.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/CancelledBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}/rating:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    post:
      operationId: rateMyBooking
      summary: Rate the facility for one of the signed-in farmer's completed bookings
      description: >-
        Once per booking, and only once it is completed; otherwise 409. The farmer and facility
        come from the booking. The facility's avg_rating and rating_count are recomputed in the
        same transaction.
      tags: [Bookings]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/RateBookingRequest'
      responses:
        '201':
          description: The booking, with its rating.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/FarmerBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}/accept:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    post:
      operationId: acceptBooking
      summary: Accept a booking awaiting the provider
      description: >-
        For the facility's owner or an admin. From pending_provider only, before
        provider_response_due_at. Another provider's booking is a 404, as an unknown id is.
      tags: [Bookings]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The booking, in the provider's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}/reject:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    post:
      operationId: rejectBooking
      summary: Reject a booking awaiting the provider
      description: >-
        For the facility's owner or an admin. From pending_provider only, before
        provider_response_due_at. The farmer is refunded everything paid online. Another
        provider's booking is a 404.
      tags: [Bookings]
      security:
        - bearerAuth: []
      requestBody:
        required: false
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/RejectBookingRequest'
      responses:
        '200':
          description: The booking, in the provider's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}/check-in:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    post:
      operationId: checkInBooking
      summary: Confirm the produce has arrived
      description: >-
        For the facility's owner only. From confirmed, on or after start_date in Lagos. Records
        the payout owed to the facility.
      tags: [Bookings]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The booking, in the provider's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /bookings/{id}/collect:
    parameters:
      - $ref: '#/components/parameters/BookingId'
    post:
      operationId: collectBooking
      summary: Confirm the produce has been collected
      description: >-
        For the facility's owner only. From in_storage.
      tags: [Bookings]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The booking, in the provider's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderBooking'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /actions/{token}:
    parameters:
      - name: token
        in: path
        required: true
        description: The token from the provider's SMS link. Never logged.
        schema:
          type: string
    get:
      operationId: getProviderLink
      summary: What a provider's SMS link is for
      description: >-
        Does not use the link. An unknown, used or expired link is the same 404.
      tags: [Action links]
      responses:
        '200':
          description: What the provider needs to decide.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderBookingRequest'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
    post:
      operationId: answerProviderLink
      summary: Accept or reject a booking from the provider's SMS link
      description: >-
        Acts as the facility's owner and uses the link, in one transaction. A 409 (the booking was
        already answered, or its deadline passed) leaves the link usable. An unknown, used or
        expired link is the same 404.
      tags: [Action links]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/ProviderLinkAction'
      responses:
        '200':
          description: The booking's new status.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProviderLinkActionResult'
        '400':
          $ref: '#/components/responses/BadRequest'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /deliveries/quote:
    post:
      operationId: quoteDelivery
      summary: Price a delivery
      description: >-
        Open to everyone; writes nothing. A quote for a booking needs that booking's farmer to be
        signed in; anyone else gets the 404 an unknown booking gets. A quote for a facility is
        inbound only. Rate limited per IP.
      tags: [Deliveries]
      security:
        - {}
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DeliveryQuoteRequest'
            example:
              direction: inbound
              provider_id: 0b8f6a3e-2d4c-4b1a-9e7f-3c5d2a1b0e9f
              start_date: '2026-12-01'
              location: { lat: 7.5, lng: 3.9 }
              load_quantity: 5
              load_unit: crates
      responses:
        '200':
          description: The fee, vehicle and window.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/DeliveryQuote'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /deliveries:
    post:
      operationId: createDelivery
      summary: Ask for a delivery for one of the signed-in farmer's bookings
      description: >-
        Farmers only. Inbound for a confirmed booking, outbound for a confirmed or in_storage one.
        Created requested and unpaid; pay it with POST /payments/initialize. An unpaid request in
        the same direction is replaced; a paid one is a 409.
      tags: [Deliveries]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DeliveryCreateRequest'
      responses:
        '201':
          description: The delivery, in the farmer's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/FarmerDelivery'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /deliveries/{id}:
    parameters:
      - $ref: '#/components/parameters/DeliveryId'
    get:
      operationId: getDelivery
      summary: One of the signed-in farmer's deliveries
      description: >-
        Farmers only. Another farmer's delivery is the same 404 as an unknown id. Has the handover
        code; never the partner's payout or ColdLink's margin.
      tags: [Deliveries]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The delivery, in the farmer's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/FarmerDelivery'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /deliveries/{id}/cancel:
    parameters:
      - $ref: '#/components/parameters/DeliveryId'
    post:
      operationId: cancelDelivery
      summary: Cancel one of the signed-in farmer's deliveries
      description: >-
        Farmers only, before pickup. A paid fee is refunded in full, admins are alerted, and a
        partner who had the job is texted. A
        delivery asked for with a booking still awaiting payment goes with the booking (409).
      tags: [Deliveries]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The cancelled delivery and what it refunds.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/CancelledDelivery'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /admin/deliveries/{id}/assign:
    parameters:
      - $ref: '#/components/parameters/DeliveryId'
    post:
      operationId: assignDelivery
      summary: Assign a delivery to a partner, or reassign it before acceptance
      description: >-
        Admins only. The delivery must be paid and `requested`, or still `assigned` (a
        reassignment ends the old partner's link and texts them). The partner must be active and
        have the delivery's vehicle (400 on partner_id). A partner whose coverage leaves out the
        facility's LGA is still assigned, with `partner.covers_facility_lga` false. The partner is
        texted `delivery_job` with an accept link.
      tags: [Delivery partner links]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/AssignDeliveryRequest'
      responses:
        '200':
          description: The delivery in the admin's view.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/AdminDelivery'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /delivery-actions/{token}:
    parameters:
      - name: token
        in: path
        required: true
        description: The token from the partner's SMS link. Never logged.
        schema:
          type: string
    get:
      operationId: getDeliveryLink
      summary: The job a delivery partner's SMS link is for
      description: >-
        Does not use the link. An unknown, used, expired or revoked link is the same 404.
      tags: [Delivery partner links]
      responses:
        '200':
          description: Which link this is, and the job as the partner may see it now.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PartnerDeliveryLink'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
    post:
      operationId: actOnDeliveryLink
      summary: Accept, decline, pick up or deliver from the partner's SMS link
      description: >-
        The accept link takes accept or decline; the update link takes picked_up, then delivered
        with the handover code. The other link's step is the same 404 as an unknown link. A move
        the job's status does not allow is 409 with `details.status`. A wrong code is 400
        `handover_code_invalid` with `details.handover_attempts_left`; after 5 the link takes no
        more codes (409, `details.handover_attempts_left` 0).
      tags: [Delivery partner links]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/PartnerDeliveryAction'
      responses:
        '200':
          description: What happened, and the job after it (null once declined).
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PartnerDeliveryActionResult'
        '400':
          $ref: '#/components/responses/BadRequest'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        '500':
          $ref: '#/components/responses/Internal'
  /payments/initialize:
    post:
      operationId: initializePayment
      summary: Start paying for one of the signed-in farmer's bookings or deliveries
      description: >-
        For a payment_pending booking whose hold is still running, charged its
        total_charged_online_kobo, or for a delivery asked for after booking that is still
        requested, unpaid and payable, charged its fee_kobo. Calling again while the payment is
        open returns the same page.
      tags: [Payments]
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/InitializePaymentRequest'
      responses:
        '200':
          description: Paystack's checkout page for the payment.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/InitializedPayment'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /payments/{reference}/verify:
    parameters:
      - name: reference
        in: path
        required: true
        schema:
          type: string
          pattern: '^CLP-[0-9a-f]{20}$'
    get:
      operationId: verifyPayment
      summary: Confirm one of the signed-in farmer's payments with Paystack
      description: >-
        Asks Paystack for the charge and, if it is paid, confirms it as the webhook would. Another
        farmer's payment is a 404, as an unknown reference is.
      tags: [Payments]
      security:
        - bearerAuth: []
      responses:
        '200':
          description: The payment's and the booking's status after confirming.
          headers:
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PaymentVerification'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '500':
          $ref: '#/components/responses/Internal'
  /webhooks/paystack:
    post:
      operationId: paystackWebhook
      summary: Paystack's webhook
      description: >-
        Signed with x-paystack-signature, the HMAC-SHA512 of the raw body with the secret key. Only
        charge.success is acted on, once; every other signed event, and a replay, is a 200 that
        changes nothing.
      tags: [Payments]
      parameters:
        - name: x-paystack-signature
          in: header
          required: true
          schema:
            type: string
            pattern: '^[0-9a-f]{128}$'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
      responses:
        '200':
          description: Received.
          content:
            application/json:
              schema:
                type: object
                required: [received]
                properties:
                  received:
                    type: boolean
                    const: true
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '500':
          $ref: '#/components/responses/Internal'
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
      description: >-
        The access token from /auth/otp/verify or /auth/refresh: HS256, 15 minutes, with claims
        sub (user id), roles and cid (ColdLink ID). Roles and the active flag are checked against
        the database on every request, not taken from the token.
    refreshCookie:
      type: apiKey
      in: cookie
      name: coldlink_refresh
      description: HttpOnly, Secure, Path=/api/v1/auth, 30 days, SameSite per AUTH_COOKIE_SAME_SITE.
  headers:
    NoStore:
      description: Always `no-store`.
      schema:
        type: string
    RefreshCookie:
      description: >-
        `coldlink_refresh=<token>; Max-Age=2592000; Path=/api/v1/auth; HttpOnly; Secure;
        SameSite=Strict`
      schema:
        type: string
    ReferenceCacheControl:
      description: Always `public, max-age=300`.
      schema:
        type: string
    XRequestId:
      description: The request's correlation ID, echoed from the request or generated.
      schema:
        type: string
        pattern: '^[A-Za-z0-9._:-]{1,128}$'
  parameters:
    BookingId:
      name: id
      in: path
      required: true
      schema:
        type: string
        format: uuid
    ProviderId:
      name: id
      in: path
      required: true
      schema:
        type: string
        format: uuid
    DeliveryId:
      name: id
      in: path
      required: true
      schema:
        type: string
        format: uuid
    XRequestId:
      name: X-Request-Id
      in: header
      required: false
      description: Correlation ID for the request. Malformed values are replaced.
      schema:
        type: string
        pattern: '^[A-Za-z0-9._:-]{1,128}$'
  schemas:
    Health:
      type: object
      required: [status, version, database]
      properties:
        status:
          type: string
          enum: [ok, degraded]
          description: degraded when any dependency is down.
        version:
          type: string
          examples: ['0.0.0']
        database:
          type: string
          enum: [up, down]
    CropCategory:
      type: object
      required: [id, slug, name]
      additionalProperties: false
      properties:
        id:
          type: string
          format: uuid
        slug:
          type: string
          pattern: '^[a-z][a-z0-9_]*$'
          examples: [vegetables, meat_poultry]
        name:
          type: string
          examples: [Vegetables]
    Crop:
      type: object
      required: [id, name, local_names, category_id, category_slug]
      additionalProperties: false
      properties:
        id:
          type: string
          format: uuid
        name:
          type: string
          examples: [Peppers]
        local_names:
          type: array
          items:
            type: string
          description: Local and Yoruba names, without tone marks; may be empty.
          examples: [[tatashe, rodo, shombo]]
        category_id:
          type: string
          format: uuid
        category_slug:
          type: string
          examples: [vegetables]
    PublicConfig:
      type: object
      required:
        - search_default_radius_km
        - search_max_radius_km
        - service_fee_kobo
        - deposit_percent
        - farmer_free_cancel_hours
      additionalProperties: false
      properties:
        search_default_radius_km:
          type: number
          exclusiveMinimum: 0
          description: Radius of a first search, in km. Never more than search_max_radius_km.
        search_max_radius_km:
          type: number
          exclusiveMinimum: 0
          description: Largest search radius, in km; an empty search is retried at it.
        service_fee_kobo:
          type: integer
          minimum: 0
          description: Flat fee the farmer pays per booking, in kobo.
        deposit_percent:
          type: number
          minimum: 0
          maximum: 1
          description: Share of the storage subtotal paid online at booking, as a fraction.
        farmer_free_cancel_hours:
          type: integer
          minimum: 0
          description: Hours before the start date until which a cancelling farmer gets the deposit back.
    OtpRequest:
      type: object
      required: [phone]
      additionalProperties: false
      properties:
        phone:
          type: string
          description: A Nigerian mobile number as typed; see Phone numbers above.
          examples: ['0803 123 4567', '+2348031234567']
    OtpRequestResponse:
      type: object
      required: [expires_in_seconds, resend_after_seconds]
      additionalProperties: false
      properties:
        expires_in_seconds:
          type: integer
          examples: [600]
        resend_after_seconds:
          type: integer
          description: How long to wait before offering to resend.
          examples: [60]
        dev_code:
          type: string
          pattern: '^[0-9]{6}$'
          description: Development with the console SMS provider only (decision 57).
    OtpVerify:
      type: object
      required: [phone]
      additionalProperties: false
      properties:
        phone:
          type: string
        code:
          type: string
          pattern: '^[0-9]{6}$'
          description: Required unless app_config otp_required is off and the number has no account.
        consent:
          type: boolean
          description: Data-protection consent; must be true to create an account.
    Session:
      type: object
      required: [access_token, token_type, expires_in, is_new_user, user]
      additionalProperties: false
      properties:
        access_token:
          type: string
        token_type:
          type: string
          enum: [Bearer]
        expires_in:
          type: integer
          description: Seconds until the access token expires.
          examples: [900]
        is_new_user:
          type: boolean
          description: True only on the sign-in that created the account, to show the new ColdLink ID.
        user:
          $ref: '#/components/schemas/UserProfile'
    UserProfile:
      type: object
      required:
        - id
        - coldlink_id
        - phone_masked
        - full_name
        - roles
        - preferred_channel
        - home_lga
        - home_lat
        - home_lng
        - consented_at
        - created_at
      additionalProperties: false
      properties:
        id:
          type: string
          format: uuid
        coldlink_id:
          type: string
          pattern: '^[0-9]{7}$'
          examples: ['4820193']
        phone_masked:
          type: string
          examples: ['+234803***4567']
        full_name:
          type: [string, 'null']
        roles:
          type: array
          minItems: 1
          items:
            type: string
            enum: [farmer, provider, delivery_partner, admin]
        preferred_channel:
          type: string
          enum: [web, whatsapp, sms]
        home_lga:
          type: [string, 'null']
        home_lat:
          type: [number, 'null']
        home_lng:
          type: [number, 'null']
        consented_at:
          type: [string, 'null']
          format: date-time
        created_at:
          type: string
          format: date-time
    ProfileUpdate:
      type: object
      minProperties: 1
      additionalProperties: false
      properties:
        full_name:
          type: [string, 'null']
          minLength: 1
          maxLength: 100
          description: Trimmed.
        preferred_channel:
          type: string
          enum: [web, whatsapp, sms]
        home_lga:
          type: [string, 'null']
          minLength: 1
          maxLength: 60
        home_lat:
          type: [number, 'null']
          minimum: -90
          maximum: 90
          description: Send with home_lng; both null clears the saved location.
        home_lng:
          type: [number, 'null']
          minimum: -180
          maximum: 180
    ProviderFields:
      type: object
      description: Fields shared by ProviderCreate and ProviderUpdate. Text is trimmed.
      properties:
        business_name:
          type: [string, 'null']
          minLength: 1
          maxLength: 120
          description: Registered business name; null for an individual.
        display_name:
          type: string
          minLength: 1
          maxLength: 80
          description: The name farmers see.
        facility_type:
          type: string
          enum: [cold_room, chest_freezer, fridge, fridge_fleet, other]
        description:
          type: [string, 'null']
          minLength: 1
          maxLength: 1000
        phone:
          type: string
          description: Where booking SMS go, as typed; see Phone numbers above.
        whatsapp:
          type: [string, 'null']
        address_text:
          type: string
          minLength: 1
          maxLength: 200
        landmark:
          type: [string, 'null']
          minLength: 1
          maxLength: 120
        lga:
          type: [string, 'null']
          minLength: 1
          maxLength: 60
        lat:
          type: number
          minimum: -90
          maximum: 90
        lng:
          type: number
          minimum: -180
          maximum: 180
        capacity_total:
          type: number
          exclusiveMinimum: 0
          description: In capacity_unit, at most 3 decimal places.
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        price_per_unit_per_day_kobo:
          type: integer
          minimum: 1
          description: Price per capacity unit per day, in kobo.
        min_storage_days:
          type: integer
          minimum: 1
          maximum: 365
          description: Defaults to 1.
        temp_min_c:
          type: [number, 'null']
          minimum: -40
          maximum: 40
        temp_max_c:
          type: [number, 'null']
          minimum: -40
          maximum: 40
          description: Not below temp_min_c.
        has_backup_power:
          type: string
          enum: [generator, solar, none, unknown]
          description: Defaults to unknown.
        category_ids:
          type: array
          minItems: 1
          uniqueItems: true
          items:
            type: string
            format: uuid
          description: Crop categories the facility can store, from /crop-categories.
    ProviderCreate:
      allOf:
        - $ref: '#/components/schemas/ProviderFields'
        - type: object
          required:
            - display_name
            - facility_type
            - address_text
            - lat
            - lng
            - capacity_total
            - capacity_unit
            - price_per_unit_per_day_kobo
            - category_ids
      unevaluatedProperties: false
    ProviderUpdate:
      allOf:
        - $ref: '#/components/schemas/ProviderFields'
        - type: object
          minProperties: 1
          properties:
            is_accepting_bookings:
              type: boolean
              description: false pauses new bookings.
      unevaluatedProperties: false
    ProviderPhoto:
      type: object
      required: [id, url]
      additionalProperties: false
      properties:
        id:
          type: string
          examples: [6f1c1a8e-0c4b-4f5e-9a3d-2b7e8c9d0a1f.jpg]
        url:
          type: string
          format: uri
    PublicProvider:
      type: object
      required:
        - id
        - display_name
        - business_name
        - facility_type
        - description
        - address_text
        - landmark
        - lga
        - lat
        - lng
        - capacity_total
        - capacity_unit
        - price_per_unit_per_day_kobo
        - min_storage_days
        - temp_min_c
        - temp_max_c
        - has_backup_power
        - is_accepting_bookings
        - avg_rating
        - rating_count
        - photos
        - categories
      properties:
        id:
          type: string
          format: uuid
        display_name:
          type: string
        business_name:
          type: [string, 'null']
        facility_type:
          type: string
          enum: [cold_room, chest_freezer, fridge, fridge_fleet, other]
        description:
          type: [string, 'null']
        address_text:
          type: string
        landmark:
          type: [string, 'null']
        lga:
          type: [string, 'null']
        lat:
          type: number
        lng:
          type: number
        capacity_total:
          type: number
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        price_per_unit_per_day_kobo:
          type: integer
        min_storage_days:
          type: integer
        temp_min_c:
          type: [number, 'null']
        temp_max_c:
          type: [number, 'null']
        has_backup_power:
          type: string
          enum: [generator, solar, none, unknown]
        is_accepting_bookings:
          type: boolean
        avg_rating:
          type: number
          minimum: 0
          maximum: 5
        rating_count:
          type: integer
        photos:
          type: array
          maxItems: 4
          items:
            $ref: '#/components/schemas/ProviderPhoto'
        categories:
          type: array
          items:
            $ref: '#/components/schemas/CropCategory'
    OwnProvider:
      allOf:
        - $ref: '#/components/schemas/PublicProvider'
        - type: object
          required:
            - phone_masked
            - whatsapp_masked
            - verification_status
            - verified_at
            - created_at
            - updated_at
          properties:
            phone_masked:
              type: string
              examples: ['+234803***4567']
            whatsapp_masked:
              type: [string, 'null']
            verification_status:
              type: string
              enum: [pending, approved, suspended, rejected]
              description: Farmers see the facility only while approved.
            verified_at:
              type: [string, 'null']
              format: date-time
              description: When an admin approved it; null if it went live without approval.
            created_at:
              type: string
              format: date-time
            updated_at:
              type: string
              format: date-time
      unevaluatedProperties: false
    SearchRequest:
      type: object
      additionalProperties: false
      required: [lat, lng, crop_id, quantity, capacity_unit, days]
      properties:
        lat:
          type: number
          minimum: -90
          maximum: 90
        lng:
          type: number
          minimum: -180
          maximum: 180
        crop_id:
          type: string
          format: uuid
          description: An unknown crop is a 400 validation_failed on crop_id.
        quantity:
          type: number
          exclusiveMinimum: 0
          description: In capacity_unit, at most 3 decimal places.
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        days:
          type: integer
          minimum: 1
          maximum: 365
        start_date:
          type: string
          format: date
          description: Defaults to today in Africa/Lagos; earlier dates are refused.
    SearchResult:
      type: object
      additionalProperties: false
      required:
        - provider
        - distance_km
        - available_quantity
        - storage_subtotal_kobo
        - service_fee_kobo
        - total_estimate_kobo
        - deposit_kobo
      properties:
        provider:
          $ref: '#/components/schemas/PublicProvider'
        distance_km:
          type: number
          description: Straight-line distance, to 0.1 km.
        available_quantity:
          type: number
          description: Free on the busiest day of the period, in the facility's capacity_unit.
        storage_subtotal_kobo:
          type: integer
        service_fee_kobo:
          type: integer
        total_estimate_kobo:
          type: integer
          description: Storage subtotal plus the service fee, before any delivery.
        deposit_kobo:
          type: integer
          description: Paid online when booking.
    SearchResponse:
      type: object
      additionalProperties: false
      required: [data, expanded_radius, radius_km, start_date, end_date]
      properties:
        data:
          type: array
          items:
            $ref: '#/components/schemas/SearchResult'
        expanded_radius:
          type: boolean
          description: True when nothing was within the default radius and the search was retried.
        radius_km:
          type: number
          description: The radius the results come from.
        start_date:
          type: string
          format: date
        end_date:
          type: string
          format: date
          description: start_date plus days.
    BookingQuoteRequest:
      type: object
      additionalProperties: false
      required: [provider_id, quantity, capacity_unit, days]
      properties:
        provider_id:
          type: string
          format: uuid
        quantity:
          type: number
          exclusiveMinimum: 0
          description: In capacity_unit, at most 3 decimal places; a whole number of crates.
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
          description: Must be the facility's unit.
        days:
          type: integer
          minimum: 1
          maximum: 365
          description: At least the facility's min_storage_days.
        start_date:
          type: string
          format: date
          description: Defaults to today in Africa/Lagos; earlier dates are refused.
        delivery:
          $ref: '#/components/schemas/DeliveryLoad'
    BookingQuote:
      type: object
      additionalProperties: false
      required:
        - provider_id
        - quantity
        - capacity_unit
        - start_date
        - duration_days
        - end_date
        - available_quantity
        - unit_price_kobo
        - storage_subtotal_kobo
        - deposit_kobo
        - balance_due_kobo
        - service_fee_kobo
        - delivery_fee_kobo
        - total_charged_online_kobo
        - delivery
      properties:
        provider_id:
          type: string
          format: uuid
        quantity:
          type: number
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        start_date:
          type: string
          format: date
        duration_days:
          type: integer
        end_date:
          type: string
          format: date
          description: start_date plus duration_days, the day the produce is collected.
        available_quantity:
          type: number
          description: Free on the busiest day of the period, in capacity_unit.
        unit_price_kobo:
          type: integer
          description: The facility's price per unit per day.
        storage_subtotal_kobo:
          type: integer
          description: quantity x duration_days x unit_price_kobo, rounded half up to the kobo.
        deposit_kobo:
          type: integer
          description: deposit_percent of the subtotal, paid online.
        balance_due_kobo:
          type: integer
          description: The rest of the subtotal, paid at the facility.
        service_fee_kobo:
          type: integer
        delivery_fee_kobo:
          type: integer
          description: The inbound delivery's fee, or 0 without one.
        total_charged_online_kobo:
          type: integer
          description: Deposit plus service fee plus delivery fee.
        delivery:
          description: The inbound delivery's quote, or null without one.
          oneOf:
            - $ref: '#/components/schemas/DeliveryQuote'
            - type: 'null'
    BookingCreateRequest:
      type: object
      description: The quote's body plus the crop.
      additionalProperties: false
      required: [provider_id, crop_id, quantity, capacity_unit, days]
      properties:
        provider_id:
          $ref: '#/components/schemas/BookingQuoteRequest/properties/provider_id'
        crop_id:
          type: string
          format: uuid
          description: A crop whose category the facility stores.
        quantity:
          $ref: '#/components/schemas/BookingQuoteRequest/properties/quantity'
        capacity_unit:
          $ref: '#/components/schemas/BookingQuoteRequest/properties/capacity_unit'
        days:
          $ref: '#/components/schemas/BookingQuoteRequest/properties/days'
        start_date:
          $ref: '#/components/schemas/BookingQuoteRequest/properties/start_date'
        delivery:
          allOf:
            - $ref: '#/components/schemas/DeliveryDetails'
          unevaluatedProperties: false
    CancelBookingRequest:
      type: object
      additionalProperties: false
      properties:
        reason:
          type: string
          minLength: 1
          maxLength: 500
          description: Trimmed; saved as cancel_reason.
    RateBookingRequest:
      type: object
      additionalProperties: false
      required: [stars]
      properties:
        stars:
          type: integer
          minimum: 1
          maximum: 5
        comment:
          type: string
          maxLength: 500
          description: Trimmed, then at most 500 characters; a blank comment is stored as null.
    FarmerBookingSummary:
      type: object
      description: A booking as GET /bookings lists it.
      required:
        - id
        - code
        - status
        - provider
        - crop
        - quantity
        - capacity_unit
        - start_date
        - duration_days
        - end_date
        - total_charged_online_kobo
        - balance_due_kobo
        - created_at
      properties:
        id:
          type: string
          format: uuid
        code:
          type: string
          pattern: '^CL-[A-HJ-NP-Z2-9]{5}$'
        status:
          type: string
          enum:
            - payment_pending
            - pending_provider
            - confirmed
            - rejected
            - expired
            - in_storage
            - cancelled
            - no_show
            - completed
        provider:
          type: object
          required: [id, display_name, lga]
          properties:
            id:
              type: string
              format: uuid
            display_name:
              type: string
            lga:
              type: [string, 'null']
        crop:
          type: object
          additionalProperties: false
          required: [id, name]
          properties:
            id:
              type: string
              format: uuid
            name:
              type: string
        quantity:
          type: number
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        start_date:
          type: string
          format: date
        duration_days:
          type: integer
        end_date:
          type: string
          format: date
          description: start_date plus duration_days, the day the produce is collected.
        total_charged_online_kobo:
          type: integer
          description: Deposit plus service fee plus delivery fee.
        balance_due_kobo:
          type: integer
          description: Paid at the facility.
        created_at:
          type: string
          format: date-time
    FarmerBooking:
      description: >-
        The farmer's view of a booking, with every amount as it was when booked. No commission,
        rate or payout.
      allOf:
        - $ref: '#/components/schemas/FarmerBookingSummary'
        - $ref: '#/components/schemas/FarmerBookingDetails'
      unevaluatedProperties: false
    FarmerBookingDetails:
      type: object
      description: What GET /bookings/{id} adds to the summary.
      required:
        - unit_price_kobo
        - storage_subtotal_kobo
        - service_fee_kobo
        - deposit_kobo
        - delivery_fee_kobo
        - payment_expires_at
        - provider_response_due_at
        - checked_in_at
        - collected_at
        - cancelled_by
        - cancel_reason
        - status_history
        - cancellation
        - rating
        - deliveries
      properties:
        unit_price_kobo:
          type: integer
        storage_subtotal_kobo:
          type: integer
        service_fee_kobo:
          type: integer
        deposit_kobo:
          type: integer
          description: Paid online.
        delivery_fee_kobo:
          type: integer
          description: The fee of a delivery requested with the booking, or 0.
        payment_expires_at:
          type: [string, 'null']
          format: date-time
          description: When an unpaid booking stops holding its space.
        provider_response_due_at:
          type: [string, 'null']
          format: date-time
        checked_in_at:
          type: [string, 'null']
          format: date-time
        collected_at:
          type: [string, 'null']
          format: date-time
        cancelled_by:
          type: [string, 'null']
          enum: [farmer, provider, system, admin, null]
        cancel_reason:
          type: [string, 'null']
        status_history:
          type: array
          description: >-
            Every status the booking has entered, oldest first, starting with payment_pending. No
            actor or user ids.
          items:
            type: object
            additionalProperties: false
            required: [status, at]
            properties:
              status:
                $ref: '#/components/schemas/FarmerBookingSummary/properties/status'
              at:
                type: string
                format: date-time
        cancellation:
          description: >-
            What cancelling now would do, worked out with the policy POST /bookings/{id}/cancel
            applies (PRD 6.6).
          oneOf:
            - type: object
              additionalProperties: false
              required: [allowed]
              properties:
                allowed:
                  const: false
            - type: object
              additionalProperties: false
              required: [allowed, refund_kobo, deposit_refund_ends_at]
              properties:
                allowed:
                  const: true
                refund_kobo:
                  type: integer
                  description: What cancelling now refunds of total_charged_online_kobo.
                deposit_refund_ends_at:
                  type: [string, 'null']
                  format: date-time
                  description: >-
                    Once confirmed, the last moment cancelling refunds the deposit
                    (farmer_free_cancel_hours before 00:00 in Lagos on start_date). Null before the
                    provider accepts, when everything is refunded.
        rating:
          description: The farmer's rating of the facility for this booking; null until rated.
          oneOf:
            - type: 'null'
            - type: object
              additionalProperties: false
              required: [stars, comment, created_at]
              properties:
                stars:
                  type: integer
                  minimum: 1
                  maximum: 5
                comment:
                  type: [string, 'null']
                created_at:
                  type: string
                  format: date-time
        deliveries:
          type: array
          description: >-
            The booking's deliveries, newest first, without unpaid requests that were cancelled or
            replaced. GET /deliveries/{id} has the rest of each.
          items:
            type: object
            additionalProperties: false
            required: [id, direction, status, paid, scheduled_for, fee_kobo]
            properties:
              id:
                type: string
                format: uuid
              direction:
                $ref: '#/components/schemas/FarmerDelivery/properties/direction'
              status:
                $ref: '#/components/schemas/FarmerDelivery/properties/status'
              paid:
                $ref: '#/components/schemas/FarmerDelivery/properties/paid'
              scheduled_for:
                $ref: '#/components/schemas/FarmerDelivery/properties/scheduled_for'
              fee_kobo:
                $ref: '#/components/schemas/FarmerDelivery/properties/fee_kobo'
        provider:
          type: object
          required: [address_text, landmark, phone]
          properties:
            address_text:
              type: string
            landmark:
              type: [string, 'null']
            phone:
              type: [string, 'null']
              pattern: '^\+234[0-9]{10}$'
              description: >-
                The facility's phone, in full, once it has accepted: only while the booking is
                confirmed, in_storage or completed. Null otherwise.
    CancelledBooking:
      allOf:
        - $ref: '#/components/schemas/FarmerBookingSummary'
        - $ref: '#/components/schemas/FarmerBookingDetails'
        - type: object
          required: [refund_kobo]
          properties:
            refund_kobo:
              type: integer
              description: What the cancellation policy refunds of total_charged_online_kobo.
      unevaluatedProperties: false
    RejectBookingRequest:
      type: object
      additionalProperties: false
      properties:
        reason:
          type: string
          minLength: 1
          maxLength: 500
          description: Trimmed; kept in the booking's event.
    ProviderBooking:
      type: object
      description: The provider's view of a booking. No farmer field, so no phone, name or ColdLink ID.
      required:
        - id
        - code
        - status
        - provider
        - crop
        - quantity
        - capacity_unit
        - start_date
        - duration_days
        - end_date
        - balance_due_kobo
        - payout_kobo
        - provider_response_due_at
        - checked_in_at
        - collected_at
      additionalProperties: false
      properties:
        id:
          type: string
          format: uuid
        code:
          type: string
          pattern: '^CL-[A-HJ-NP-Z2-9]{5}$'
        status:
          type: string
          enum:
            - payment_pending
            - pending_provider
            - confirmed
            - rejected
            - expired
            - in_storage
            - cancelled
            - no_show
            - completed
        provider:
          type: object
          required: [id, display_name]
          additionalProperties: false
          properties:
            id:
              type: string
              format: uuid
            display_name:
              type: string
        crop:
          type: object
          required: [id, name]
          additionalProperties: false
          properties:
            id:
              type: string
              format: uuid
            name:
              type: string
        quantity:
          type: number
          exclusiveMinimum: 0
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        start_date:
          type: string
          format: date
        duration_days:
          type: integer
          minimum: 1
        end_date:
          type: string
          format: date
        balance_due_kobo:
          type: integer
          description: Paid by the farmer at the facility.
        payout_kobo:
          type: integer
          description: What ColdLink pays the facility after check-in, the deposit less the commission.
        provider_response_due_at:
          type: [string, 'null']
          format: date-time
        checked_in_at:
          type: [string, 'null']
          format: date-time
        collected_at:
          type: [string, 'null']
          format: date-time
    ProviderBookingDetail:
      description: The provider's view of a booking with its status history.
      allOf:
        - $ref: '#/components/schemas/ProviderBooking'
        - type: object
          required: [status_history]
          properties:
            status_history:
              $ref: '#/components/schemas/FarmerBookingDetails/properties/status_history'
    ProviderDashboardList:
      type: object
      additionalProperties: false
      required: [count, items]
      properties:
        count:
          type: integer
          minimum: 0
        items:
          type: array
          maxItems: 5
          description: The first five, in the group's order.
          items:
            $ref: '#/components/schemas/ProviderBooking'
    ProviderDashboard:
      type: object
      additionalProperties: false
      required: [provider, occupancy, requests, upcoming, in_storage, earnings]
      properties:
        provider:
          type: object
          additionalProperties: false
          required: [id, display_name]
          properties:
            id:
              type: string
              format: uuid
            display_name:
              type: string
        occupancy:
          type: object
          additionalProperties: false
          description: >-
            Space booked today in Lagos: the capacity less what is free that day, counting live
            holds, bookings awaiting an answer, confirmed and stored.
          required: [date, used, total, capacity_unit]
          properties:
            date:
              type: string
              format: date
            used:
              type: number
              minimum: 0
            total:
              type: number
              minimum: 0
            capacity_unit:
              $ref: '#/components/schemas/ProviderBooking/properties/capacity_unit'
        requests:
          $ref: '#/components/schemas/ProviderDashboardList'
        upcoming:
          $ref: '#/components/schemas/ProviderDashboardList'
        in_storage:
          $ref: '#/components/schemas/ProviderDashboardList'
        earnings:
          $ref: '#/components/schemas/ProviderEarnings'
    ProviderEarnings:
      type: object
      additionalProperties: false
      description: Sums of all the facility's payouts.
      required: [owed_kobo, paid_kobo]
      properties:
        owed_kobo:
          type: integer
          minimum: 0
        paid_kobo:
          type: integer
          minimum: 0
    ProviderPayout:
      type: object
      description: >-
        One payout to the facility. paid_at and reference are set when it is paid and null while
        it is owed. Never who recorded it, and nothing about the farmer.
      additionalProperties: false
      required: [id, amount_kobo, status, created_at, paid_at, reference, booking]
      properties:
        id:
          type: string
          format: uuid
        amount_kobo:
          type: integer
          minimum: 1
        status:
          type: string
          enum: [owed, paid]
        created_at:
          type: string
          format: date-time
          description: When the produce was checked in and the payout became owed.
        paid_at:
          type: [string, 'null']
          format: date-time
        reference:
          type: [string, 'null']
          description: The transfer's reference.
        booking:
          type: object
          additionalProperties: false
          required: [id, code, crop, start_date, duration_days, end_date]
          properties:
            id:
              type: string
              format: uuid
            code:
              $ref: '#/components/schemas/ProviderBooking/properties/code'
            crop:
              $ref: '#/components/schemas/ProviderBooking/properties/crop'
            start_date:
              type: string
              format: date
            duration_days:
              type: integer
              minimum: 1
            end_date:
              type: string
              format: date
    ProviderBookingRequest:
      type: object
      description: What a provider's SMS link shows, and nothing more.
      required:
        - code
        - facility_name
        - crop_name
        - quantity
        - capacity_unit
        - start_date
        - duration_days
        - end_date
        - payout_kobo
        - response_due_at
      additionalProperties: false
      properties:
        code:
          type: string
          pattern: '^CL-[A-HJ-NP-Z2-9]{5}$'
        facility_name:
          type: string
        crop_name:
          type: string
        quantity:
          type: number
          exclusiveMinimum: 0
        capacity_unit:
          type: string
          enum: [sqm, crates, kg]
        start_date:
          type: string
          format: date
        duration_days:
          type: integer
          minimum: 1
        end_date:
          type: string
          format: date
        payout_kobo:
          type: integer
        response_due_at:
          type: [string, 'null']
          format: date-time
          description: When the provider must answer by; after it the link can only get a 409.
    ProviderLinkAction:
      type: object
      required: [action]
      additionalProperties: false
      properties:
        action:
          type: string
          enum: [accept, reject]
    ProviderLinkActionResult:
      type: object
      required: [status]
      additionalProperties: false
      properties:
        status:
          type: string
          enum: [confirmed, rejected]
    InitializePaymentRequest:
      oneOf:
        - type: object
          required: [booking_id]
          additionalProperties: false
          properties:
            booking_id:
              type: string
              format: uuid
        - type: object
          required: [delivery_request_id]
          additionalProperties: false
          properties:
            delivery_request_id:
              type: string
              format: uuid
    InitializedPayment:
      type: object
      required: [authorization_url, reference]
      additionalProperties: false
      properties:
        authorization_url:
          type: string
          format: uri
          description: Paystack's checkout page.
        reference:
          type: string
          pattern: '^CLP-[0-9a-f]{20}$'
    PaymentVerification:
      type: object
      required: [reference, payment_status, booking_id, booking_status, delivery_request_id]
      additionalProperties: false
      properties:
        reference:
          type: string
          pattern: '^CLP-[0-9a-f]{20}$'
        payment_status:
          type: string
          enum: [initiated, success, failed, refunded, partially_refunded]
          description: refunded when the payment came too late for the booking.
        booking_id:
          type: string
          format: uuid
        booking_status:
          type: string
          enum:
            - payment_pending
            - pending_provider
            - confirmed
            - rejected
            - expired
            - in_storage
            - cancelled
            - no_show
            - completed
        delivery_request_id:
          type: [string, 'null']
          format: uuid
          description: The delivery a delivery charge pays for; null for a booking's own charge.
    DeliveryLocation:
      type: object
      required: [lat, lng]
      additionalProperties: false
      properties:
        lat:
          type: number
          minimum: -90
          maximum: 90
        lng:
          type: number
          minimum: -180
          maximum: 180
    DeliveryLoad:
      type: object
      description: The farmer's point and the load, as a quote needs them.
      required: [location, load_quantity, load_unit]
      additionalProperties: false
      properties:
        location:
          $ref: '#/components/schemas/DeliveryLocation'
        load_quantity:
          type: number
          exclusiveMinimum: 0
          description: At most 3 decimal places; a whole number of crates.
        load_unit:
          type: string
          enum: [sqm, crates, kg]
    DeliveryQuoteRequest:
      type: object
      description: Either booking_id, or provider_id (inbound only) with an optional start_date.
      required: [direction, location, load_quantity, load_unit]
      additionalProperties: false
      properties:
        direction:
          type: string
          enum: [inbound, outbound]
        booking_id:
          type: string
          format: uuid
        provider_id:
          type: string
          format: uuid
        start_date:
          type: string
          format: date
          description: With provider_id; defaults to today in Africa/Lagos.
        location:
          $ref: '#/components/schemas/DeliveryLocation'
        load_quantity:
          $ref: '#/components/schemas/DeliveryLoad/properties/load_quantity'
        load_unit:
          $ref: '#/components/schemas/DeliveryLoad/properties/load_unit'
    DeliveryQuote:
      type: object
      required: [direction, distance_km, vehicle_type, fee_kobo, earliest_date, latest_date]
      additionalProperties: false
      properties:
        direction:
          type: string
          enum: [inbound, outbound]
        distance_km:
          type: number
          description: Straight-line distance x road_distance_factor, to 0.1 km.
        vehicle_type:
          type: string
          enum: [bike, tricycle, van, truck]
        fee_kobo:
          type: integer
          description: max(min fee, base fee + per-km fee x distance_km), rounded half up.
        earliest_date:
          type: string
          format: date
          description: The first day scheduled_for may be, in Lagos.
        latest_date:
          type: string
          format: date
          description: The last day scheduled_for may be, in Lagos.
    DeliveryDetails:
      type: object
      description: A delivery as the farmer asks for it. The fee is worked out by the API.
      required:
        - address_text
        - location
        - contact_phone
        - load_description
        - load_quantity
        - load_unit
        - scheduled_for
      properties:
        address_text:
          type: string
          minLength: 1
          maxLength: 300
          description: The farmer's end, pickup for inbound and drop-off for outbound.
        location:
          $ref: '#/components/schemas/DeliveryLocation'
        contact_phone:
          type: string
          description: A Nigerian mobile number as typed; stored as +234 and ten digits.
        contact_name:
          type: string
          minLength: 1
          maxLength: 100
        load_description:
          type: string
          minLength: 1
          maxLength: 300
        load_quantity:
          $ref: '#/components/schemas/DeliveryLoad/properties/load_quantity'
        load_unit:
          $ref: '#/components/schemas/DeliveryLoad/properties/load_unit'
        scheduled_for:
          type: string
          format: date
          description: A day inside the booking's delivery window, in Lagos.
    DeliveryCreateRequest:
      allOf:
        - type: object
          required: [booking_id, direction]
          properties:
            booking_id:
              type: string
              format: uuid
            direction:
              type: string
              enum: [inbound, outbound]
        - $ref: '#/components/schemas/DeliveryDetails'
      unevaluatedProperties: false
    FarmerDelivery:
      type: object
      description: >-
        The farmer's view of a delivery. Never the partner's payout or ColdLink's margin. As sent
        by GET /deliveries/{id}, it has no other properties.
      required:
        - id
        - booking_id
        - direction
        - status
        - paid
        - pickup_text
        - pickup_location
        - dropoff_text
        - dropoff_location
        - contact_name
        - contact_phone_masked
        - load_description
        - load_quantity
        - load_unit
        - distance_km
        - vehicle_type
        - fee_kobo
        - scheduled_for
        - handover_code
        - assigned_at
        - picked_up_at
        - delivered_at
        - created_at
        - cancellation
      properties:
        id:
          type: string
          format: uuid
        booking_id:
          type: string
          format: uuid
        direction:
          type: string
          enum: [inbound, outbound]
        status:
          type: string
          enum: [requested, assigned, accepted, picked_up, delivered, cancelled, failed]
        paid:
          type: boolean
          description: True once the fee is paid, with the booking or through its own charge.
        pickup_text:
          type: string
        pickup_location:
          $ref: '#/components/schemas/DeliveryLocation'
        dropoff_text:
          type: string
        dropoff_location:
          $ref: '#/components/schemas/DeliveryLocation'
        contact_name:
          type: [string, 'null']
        contact_phone_masked:
          type: string
          example: '+234803***4567'
        load_description:
          type: string
        load_quantity:
          type: number
        load_unit:
          type: string
          enum: [sqm, crates, kg]
        distance_km:
          type: number
        vehicle_type:
          type: string
          enum: [bike, tricycle, van, truck]
        fee_kobo:
          type: integer
        scheduled_for:
          type: string
          format: date
        handover_code:
          type: string
          pattern: '^[0-9]{4}$'
          description: Given to whoever receives the load, who tells it to the driver.
        assigned_at:
          type: [string, 'null']
          format: date-time
        picked_up_at:
          type: [string, 'null']
          format: date-time
        delivered_at:
          type: [string, 'null']
          format: date-time
        created_at:
          type: string
          format: date-time
        cancellation:
          oneOf:
            - type: object
              required: [allowed]
              additionalProperties: false
              properties:
                allowed:
                  const: false
            - type: object
              required: [allowed, refund_kobo]
              additionalProperties: false
              properties:
                allowed:
                  const: true
                refund_kobo:
                  type: integer
    CancelledDelivery:
      allOf:
        - $ref: '#/components/schemas/FarmerDelivery'
        - type: object
          required: [refund_kobo]
          properties:
            refund_kobo:
              type: integer
              description: The whole fee if it was paid, otherwise 0.
      unevaluatedProperties: false
    AssignDeliveryRequest:
      type: object
      required: [partner_id]
      properties:
        partner_id:
          type: string
          format: uuid
      additionalProperties: false
    AdminDelivery:
      type: object
      description: >-
        The admin's view of a delivery. The contact number is masked and the handover code is not
        in it.
      required:
        - id
        - booking_id
        - booking_code
        - direction
        - status
        - paid
        - pickup_text
        - dropoff_text
        - contact_name
        - contact_phone_masked
        - load_description
        - load_quantity
        - load_unit
        - vehicle_type
        - distance_km
        - fee_kobo
        - partner_payout_kobo
        - platform_margin_kobo
        - scheduled_for
        - assigned_at
        - picked_up_at
        - delivered_at
        - handover_failed_attempts
        - partner
      properties:
        id: { type: string, format: uuid }
        booking_id: { type: string, format: uuid }
        booking_code: { type: string, examples: [CL-7K3Q9] }
        direction: { type: string, enum: [inbound, outbound] }
        status:
          type: string
          enum: [requested, assigned, accepted, picked_up, delivered, cancelled, failed]
        paid: { type: boolean }
        pickup_text: { type: string }
        dropoff_text: { type: string }
        contact_name: { type: [string, 'null'] }
        contact_phone_masked: { type: string, examples: ['+234803***4567'] }
        load_description: { type: string }
        load_quantity: { type: number }
        load_unit: { type: string, enum: [crates, kg, sqm] }
        vehicle_type: { type: string, enum: [bike, tricycle, van, truck] }
        distance_km: { type: number }
        fee_kobo: { type: integer }
        partner_payout_kobo: { type: integer }
        platform_margin_kobo: { type: integer }
        scheduled_for: { type: string, format: date }
        assigned_at: { type: [string, 'null'], format: date-time }
        picked_up_at: { type: [string, 'null'], format: date-time }
        delivered_at: { type: [string, 'null'], format: date-time }
        handover_failed_attempts: { type: integer }
        partner:
          type: [object, 'null']
          required: [id, company_name, covers_facility_lga]
          properties:
            id: { type: string, format: uuid }
            company_name: { type: string }
            covers_facility_lga:
              type: boolean
              description: False when the partner lists LGAs and the facility's is not one.
      additionalProperties: false
    PartnerDeliveryJob:
      type: object
      description: >-
        What the partner sees. `facility.address`, `farmer_address` and `contact` are null unless
        the job is accepted or picked up. Never the farmer's fee, ColdLink's margin or the handover
        code.
      required:
        - booking_code
        - direction
        - status
        - scheduled_for
        - facility
        - farmer_address
        - contact
        - load_description
        - load_quantity
        - load_unit
        - vehicle_type
        - distance_km
        - payout_kobo
        - handover_attempts_left
      properties:
        booking_code: { type: string, examples: [CL-7K3Q9] }
        direction: { type: string, enum: [inbound, outbound] }
        status:
          type: string
          enum: [requested, assigned, accepted, picked_up, delivered, cancelled, failed]
        scheduled_for: { type: string, format: date }
        facility:
          type: object
          required: [name, lga, address]
          properties:
            name: { type: string }
            lga: { type: [string, 'null'] }
            address: { type: [string, 'null'] }
        farmer_address: { type: [string, 'null'] }
        contact:
          type: [object, 'null']
          required: [name, phone]
          properties:
            name: { type: [string, 'null'] }
            phone: { type: string, examples: ['+2348031234567'] }
        load_description: { type: string }
        load_quantity: { type: number }
        load_unit: { type: string, enum: [crates, kg, sqm] }
        vehicle_type: { type: string, enum: [bike, tricycle, van, truck] }
        distance_km: { type: number }
        payout_kobo: { type: integer }
        handover_attempts_left: { type: integer, minimum: 0, maximum: 5 }
      additionalProperties: false
    PartnerDeliveryLink:
      type: object
      required: [link, job]
      properties:
        link: { type: string, enum: [accept, update] }
        job:
          $ref: '#/components/schemas/PartnerDeliveryJob'
      additionalProperties: false
    PartnerDeliveryAction:
      oneOf:
        - type: object
          required: [action]
          properties:
            action: { type: string, enum: [accept, decline, picked_up] }
          additionalProperties: false
        - type: object
          required: [action, handover_code]
          properties:
            action: { type: string, const: delivered }
            handover_code: { type: string, pattern: '^[0-9]{4}$' }
          additionalProperties: false
    PartnerDeliveryActionResult:
      type: object
      required: [outcome, job]
      properties:
        outcome: { type: string, enum: [accepted, declined, picked_up, delivered] }
        job:
          oneOf:
            - $ref: '#/components/schemas/PartnerDeliveryJob'
            - type: 'null'
      additionalProperties: false
    ErrorCode:
      type: string
      enum:
        - bad_request
        - validation_failed
        - not_found
        - conflict
        - payload_too_large
        - rate_limited
        - internal
        - unauthorized
        - forbidden
        - otp_invalid
        - consent_required
        - account_disabled
        - handover_code_invalid
    ValidationIssue:
      type: object
      required: [location, path, message]
      properties:
        location:
          type: string
          enum: [body, query, params]
        path:
          type: string
          description: Dot-separated path to the field; empty for the whole location.
          examples: [quantity, items.0.crop_id]
        message:
          type: string
    Error:
      type: object
      required: [error]
      properties:
        error:
          type: object
          required: [code, message]
          properties:
            code:
              $ref: '#/components/schemas/ErrorCode'
            message:
              type: string
            details:
              description: Extra context. For validation_failed, an array of ValidationIssue.
  responses:
    BadRequest:
      description: The body is not valid JSON, or validation failed.
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    NotFound:
      description: No such route or resource.
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    Conflict:
      description: The request clashes with the resource's current state.
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    PayloadTooLarge:
      description: The JSON body is over 100 kB, or a photo is over 5 MB.
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    RateLimited:
      description: Too many requests.
      headers:
        Retry-After:
          schema:
            type: integer
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    Unauthorized:
      description: No valid access token.
      headers:
        WWW-Authenticate:
          schema:
            type: string
            enum: [Bearer]
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
          example:
            error:
              code: unauthorized
              message: Sign in to continue.
    Forbidden:
      description: A role the route needs is missing, or the origin is outside CORS_ORIGINS.
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
          example:
            error:
              code: forbidden
              message: You don't have access to this.
    Internal:
      description: An unexpected error. The message is generic.
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
```
