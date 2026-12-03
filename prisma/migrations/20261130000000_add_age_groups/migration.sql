-- DropIndex
DROP INDEX "events_name_gender_key";

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "ageGroupId" TEXT;

-- AlterTable
ALTER TABLE "students" ADD COLUMN     "ageGroupId" TEXT;

-- CreateTable
CREATE TABLE "age_groups" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "age_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "performance_two_selections" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "selectedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "performance_two_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "age_groups_name_key" ON "age_groups"("name");

-- CreateIndex
CREATE INDEX "performance_two_selections_eventId_idx" ON "performance_two_selections"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "performance_two_selections_studentId_eventId_key" ON "performance_two_selections"("studentId", "eventId");

-- CreateIndex
CREATE INDEX "events_ageGroupId_idx" ON "events"("ageGroupId");

-- CreateIndex
CREATE UNIQUE INDEX "events_name_gender_ageGroupId_key" ON "events"("name", "gender", "ageGroupId");

-- CreateIndex
CREATE INDEX "students_ageGroupId_idx" ON "students"("ageGroupId");

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_ageGroupId_fkey" FOREIGN KEY ("ageGroupId") REFERENCES "age_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_ageGroupId_fkey" FOREIGN KEY ("ageGroupId") REFERENCES "age_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "performance_two_selections" ADD CONSTRAINT "performance_two_selections_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "performance_two_selections" ADD CONSTRAINT "performance_two_selections_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "performance_two_selections" ADD CONSTRAINT "performance_two_selections_selectedById_fkey" FOREIGN KEY ("selectedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed the default "Open" age group and assign it to every existing student and event,
-- so nothing is left without an age group after this migration.
INSERT INTO "age_groups" ("id", "name", "isDefault", "createdAt", "updatedAt")
VALUES ('age_group_open', 'Open', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;

UPDATE "students" SET "ageGroupId" = (SELECT "id" FROM "age_groups" WHERE "name" = 'Open') WHERE "ageGroupId" IS NULL;
UPDATE "events" SET "ageGroupId" = (SELECT "id" FROM "age_groups" WHERE "name" = 'Open') WHERE "ageGroupId" IS NULL;
