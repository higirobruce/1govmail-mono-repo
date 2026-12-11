-- My Day: per-user display preference and first-run tracking. All nullable, no backfill:
-- a NULL todayIntroSeenAt is what makes existing users see the intro once after upgrade.
ALTER TABLE "users" ADD COLUMN "todayMode" TEXT;
ALTER TABLE "users" ADD COLUMN "todayIntroSeenAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "todayLastShownDate" TEXT;
ALTER TABLE "users" ADD COLUMN "timeZone" TEXT;
