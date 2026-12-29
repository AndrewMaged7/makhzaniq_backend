# Billing and Paymob

## Plans
Created on first start as **placeholders** (prices in piastres):

| Plan | Monthly | Yearly | Warehouses | Members | Products |
| --- | --- | --- | --- | --- | --- |
| FREE | 0 | 0 | 1 | 3 | 100 |
| PRO | 49900 | 499000 | 5 | 20 | 5000 |
| BUSINESS | 149900 | 1499000 | unlimited | unlimited | unlimited |

Set real values with `PATCH /platform/plans/{id}` before launch.

## Trial and lapsed access
- The free trial (`TRIAL_DAYS`, 14, **no limits**) needs an account's first organization **and** a device that never had one. Otherwise the organization starts read-only.
- `POST /organizations` takes `deviceId` and `platform` (`android` | `ios`). Without them there is no trial. Only an HMAC of the id is stored (`TrialClaim`); changing `APP_SECRET` forgets past claims.
- The device id is whatever the client sends, so this stops casual repeat sign-ups, not someone who forges requests. Stronger options, not implemented: phone OTP, Play Integrity, App Attest. `/subscriptions/current` reports `effectivePlan.code = "TRIAL"`.
- After the trial, or after a paid period and its grace days (or a full refund), the organization is **read-only**: writes answer `402 SUBSCRIPTION_REQUIRED`. Paying, notifications, report export, support access, changing a member and cancelling an invitation still work.
- The app should open the subscription screen on that code.
- `FREE` is only the internal marker of this state and is not offered for sale.

## Flow
1. `POST /subscriptions/checkout {planCode, interval}` (with `Idempotency-Key`) creates an invoice and returns `checkoutUrl`.
2. The app opens it (browser or WebView). Card data goes to Paymob only.
3. Paymob calls `POST /api/v1/billing/webhooks/paymob`. The HMAC is verified, amount, currency and integration id are checked, and only then is the invoice paid and the plan activated.
4. The redirect back to the app proves nothing: poll `GET /subscriptions/invoices/{id}` or `/subscriptions/current`.

Renewal is manual. After a paid period ends there are 7 days of grace, then the organization is read-only. Downgrades take effect at renewal. Data above a limit is kept; only creating more is blocked.

## Refunds
A full refund or void marks the invoice `REFUNDED` and takes back the time it bought. A partial refund (`refunded_amount_cents` below the invoice total) is written to the audit log and changes nothing else. If the refunded payment was made during the free trial and the trial has not ended yet, the organization returns to the trial for the remaining days.

`refunded_amount_cents` is not one of the fields Paymob signs, so it is only as trustworthy as the HTTPS connection to the callback.

## Going live
Payment and full refund have been run against Paymob in test mode. Before live keys:
1. Set the four `PAYMOB_*` variables and a public https `APP_PUBLIC_URL`.
2. Test a decline, a partial refund and a full refund, and check the invoice and subscription after each.
3. Confirm the saved-card (TOKEN) callback is accepted if your account sends it.

A second successful charge on one invoice is written to the audit log as `payment.duplicate_charge`: refund it from the Paymob dashboard.
