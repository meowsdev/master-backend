-- Admin's per-provider toggle: hold / cancel requests and job costs approved on their own after an hour unanswered.
-- Additive only: one new column, false (off) for every existing provider.
ALTER TABLE "ProviderProfile" ADD COLUMN "autoApproveRequests" BOOLEAN NOT NULL DEFAULT false;
