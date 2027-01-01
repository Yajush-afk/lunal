-- When a paused sandbox is woken and paused again, so a provider that only keeps them for a while doesn't delete it.
ALTER TABLE "Sandbox" ADD COLUMN "pauseRenewAt" TIMESTAMP(3);

CREATE INDEX "Sandbox_status_pauseRenewAt_idx" ON "Sandbox"("status", "pauseRenewAt");
