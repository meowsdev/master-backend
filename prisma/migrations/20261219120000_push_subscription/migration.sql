-- Adds "PushSubscription": the browsers (later the phones) that agreed to show a person notifications while
-- the app is closed (owner, 2026-12-19).
--
-- Purely additive: one new table, nothing existing is touched, no column is renamed or dropped, no data is
-- moved. Every row is written by the person's own browser agreeing to notifications, and is deleted again
-- when that browser's address stops working. Losing the whole table costs nothing but a re-ask for
-- permission, so there is nothing here to back up.
--
-- ROLLBACK:
--   DROP TABLE "PushSubscription";

CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" VARCHAR(500) NOT NULL,
    "p256dh" VARCHAR(255),
    "auth" VARCHAR(255),
    "provider" VARCHAR(10) NOT NULL DEFAULT 'WEB',
    "userAgent" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- One row per browser: agreeing again from the same browser updates that row instead of adding another.
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

-- Deleting a person takes their devices with them.
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
