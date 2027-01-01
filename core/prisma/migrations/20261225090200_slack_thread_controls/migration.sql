ALTER TABLE "SlackTaskBinding"
  ADD COLUMN "activeThreadTs" TEXT,
  ADD COLUMN "disconnectedThreadTs" TEXT,
  ADD COLUMN "slackOwnerUserId" TEXT,
  ADD COLUMN "mutedAt" TIMESTAMP(3),
  ADD COLUMN "controlVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cardTs" TEXT,
  ADD COLUMN "cardLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "cardFingerprint" TEXT,
  ADD COLUMN "sourceUrl" TEXT;

UPDATE "SlackTaskBinding" SET "activeThreadTs" = "threadTs";
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_active_thread_matches_root"
  CHECK (
    ("activeThreadTs" IS NOT NULL AND "activeThreadTs" = "threadTs" AND "disconnectedThreadTs" IS NULL)
    OR ("activeThreadTs" IS NULL AND "disconnectedThreadTs" IS NOT NULL AND "threadTs" = 'disconnected:' || "id")
  );

-- Old core versions still insert only threadTs. Keep those writes active
-- during a rolling deploy, and retain the original unique lookup.
CREATE FUNCTION "slack_binding_activate_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."activeThreadTs" IS NULL AND NEW."disconnectedThreadTs" IS NULL THEN
    NEW."activeThreadTs" := NEW."threadTs";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "SlackTaskBinding_activate_insert"
  BEFORE INSERT ON "SlackTaskBinding" FOR EACH ROW EXECUTE FUNCTION "slack_binding_activate_insert"();
CREATE UNIQUE INDEX "SlackTaskBinding_installationId_channelId_activeThreadTs_key"
  ON "SlackTaskBinding"("installationId", "channelId", "activeThreadTs");
CREATE INDEX "SlackTaskBinding_thread_history_idx"
  ON "SlackTaskBinding"("installationId", "channelId", "disconnectedThreadTs", "createdAt");
