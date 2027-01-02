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

## Google sign-in
`POST /auth/google {"idToken", "acceptTerms"?, "termsVersion"?}` returns the same session as `/auth/login`.

- The ID token is verified on the server (signature, audience in `GOOGLE_CLIENT_IDS`, issuer, expiry, verified email).
- A new account needs `acceptTerms` and `termsVersion`; without them the answer is `422 TERMS_REQUIRED`.
- An existing account with the same email is linked, and told by email. A never-verified one is taken over by the mailbox owner and its old password stops working.
- Only Gmail and Google Workspace addresses are accepted (others: `403 GOOGLE_NOT_ALLOWED`). Platform admins must use password and code.
- Google-created accounts have no usable password. Actions that ask for one (change email, transfer ownership) need "forgot password" first.

### Flutter (`google_sign_in` 7)
```dart
await GoogleSignIn.instance.initialize(serverClientId: '<web client id>');
final account = await GoogleSignIn.instance.authenticate();
final idToken = account.authentication.idToken; // send to POST /auth/google
```
