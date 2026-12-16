CREATE TABLE "RemoteAnnouncementSource" (
    "id" SERIAL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT,
    "lastUsedAt" TIMESTAMPTZ(3)
);
CREATE UNIQUE INDEX "RemoteAnnouncementSource_address_key" ON "RemoteAnnouncementSource"("address");

CREATE TABLE "RemoteAnnouncement" (
    "id" TEXT PRIMARY KEY,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "color" VARCHAR(7) NOT NULL CHECK ("color" ~ '^#[0-9a-f]{6}$'),
    "priority" INTEGER NOT NULL CHECK ("priority" BETWEEN 1 AND 10),
    "scope" TEXT NOT NULL CHECK ("scope" IN ('university', 'faculty', 'building', 'room')),
    "targets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "sourceIp" TEXT,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelledBy" TEXT,
    CHECK ("endsAt" IS NULL OR "endsAt" > "startsAt")
);
CREATE INDEX "RemoteAnnouncement_cancelledAt_endsAt_idx" ON "RemoteAnnouncement"("cancelledAt", "endsAt");

CREATE TABLE "PlanRoom" (
    "id" TEXT PRIMARY KEY,
    "faculty" TEXT NOT NULL,
    "building" TEXT NOT NULL,
    "room" TEXT NOT NULL,
    "refreshedAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "PlanRoom_faculty_idx" ON "PlanRoom"("faculty");
CREATE INDEX "PlanRoom_building_idx" ON "PlanRoom"("building");
