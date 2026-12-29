-- One push token per signed-in session; revoking or deleting the session stops the pushes.
CREATE TABLE "DeviceToken" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "sessionId" UUID NOT NULL REFERENCES "Session"("id") ON DELETE CASCADE,
  "token" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeviceToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DeviceToken_token_key" ON "DeviceToken"("token");
CREATE UNIQUE INDEX "DeviceToken_sessionId_key" ON "DeviceToken"("sessionId");
CREATE INDEX "DeviceToken_userId_idx" ON "DeviceToken"("userId");

ALTER TABLE "NotificationPreference" ADD COLUMN "push" BOOLEAN NOT NULL DEFAULT true;
