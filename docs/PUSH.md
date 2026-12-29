# Mobile push notifications (Firebase Cloud Messaging)

## Server
1. Create a project at console.firebase.google.com and add the Android and iOS apps to it.
2. Project settings → Service accounts → Generate new private key. This downloads a JSON file. It is a secret: keep it outside the repository and never put it in the app.
3. Set `FIREBASE_SERVICE_ACCOUNT` to the file's path (or to the JSON itself on one line) and restart. Without it, push is off and nothing else changes.

## App
- After login, and whenever `FirebaseMessaging.instance.onTokenRefresh` fires: `PUT /api/v1/devices/push-token {"token": "...", "platform": "android" | "ios"}`.
- `DELETE /api/v1/devices/push-token` turns push off for this phone. Logging out stops pushes without calling it.
- The message carries `title`, `body` and `data` (`notificationId`, `organizationId`, `type`, and when relevant `resourceType`, `resourceId`). `GET /notifications/{id}` needs the `X-Organization-Id` from `data`.
- iOS also needs an APNs key uploaded in the Firebase project settings and the Push Notifications capability in Xcode.
- Android 13+ must ask for the notification permission.

## Preferences
`PUT /notifications/preferences` accepts `push` per type (default on). Security and payment alerts are always pushed.
