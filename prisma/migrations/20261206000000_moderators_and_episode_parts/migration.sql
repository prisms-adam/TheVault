-- Upgrade an existing Vault without rewriting users, videos or engagement data.
BEGIN IMMEDIATE;
ALTER TABLE "User" ADD COLUMN "isModerator" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Video" ADD COLUMN "episodeId" TEXT REFERENCES "Video" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Video" ADD COLUMN "partOrder" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "Video_episodeId_partOrder_key" ON "Video"("episodeId", "partOrder");
COMMIT;
