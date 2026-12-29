-- When the free trial of an organization ends (NULL: it never had one).
ALTER TABLE "Subscription" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
UPDATE "Subscription" s SET "trialEndsAt" = o."createdAt" + interval '14 days'
  FROM "Organization" o
 WHERE o.id = s."organizationId"
   AND NOT EXISTS (SELECT 1 FROM "Organization" e WHERE e."createdById" = o."createdById" AND e.id <> o.id AND e."createdAt" < o."createdAt");

-- One free trial per device. Only a keyed hash of the device id is kept.
CREATE TABLE "TrialClaim" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "deviceHash" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "userId" UUID NOT NULL REFERENCES "User"("id"),
  "organizationId" UUID NOT NULL REFERENCES "Organization"("id"),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TrialClaim_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TrialClaim_deviceHash_key" ON "TrialClaim"("deviceHash");
