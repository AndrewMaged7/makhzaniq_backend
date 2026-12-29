# Authentication

## Flows
1. **Register** `POST /auth/register` returns `challengeId` and emails a 6-digit code. The answer is the same whether or not the email exists.
2. **Verify** `POST /auth/verify-otp {challengeId, code}` activates the account and signs in.
3. **Resend** `POST /auth/resend-otp {email, challengeId}`. It needs the caller's own `challengeId` and returns a new one.
4. **Login** `POST /auth/login`. Returns tokens, the user and their memberships. Platform administrators receive `secondFactorRequired` and finish with `POST /auth/admin/verify-otp`.
5. **Forgot / reset** `POST /auth/forgot-password`, then `POST /auth/reset-password {challengeId, code, newPassword}`. All sessions end.
6. **Change password / email** under `/me`. Both ask for the current password; other sessions end; the old address is told.

## Tokens
- Access token: JWT (HS256), 15 minutes. The session is checked in the database on every request, so logout and suspension apply immediately.
- Refresh token: random, stored hashed, **single use**. `POST /auth/refresh` returns a new one. Reusing an old one ends the whole session.
- Sessions last 30 days.

Flutter: keep the refresh token in secure storage, refresh from one place only (two parallel refreshes look like theft), and on `401` after a refresh send the user to login.

## Passwords and codes
- 10 to 128 characters with at least one letter and one number. Stored with Argon2id.
- Codes live 10 minutes, allow 5 attempts, work once, and are stored as a keyed hash.

## Limits
Login: 5 tries per 15 minutes per email and IP, 30 per email. Codes: 5 per hour per email and purpose. Sensitive routes also have per-IP limits. Exceeding one answers `429 RATE_LIMITED`.
