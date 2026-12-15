CREATE TABLE "ReaderDisplay" (
    "id" SERIAL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ReaderDisplay_tokenHash_key" ON "ReaderDisplay"("tokenHash");

CREATE TABLE "ReaderDisplayReader" (
    "displayId" INTEGER NOT NULL REFERENCES "ReaderDisplay"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "readerId" TEXT NOT NULL REFERENCES "AttendanceReader"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY ("displayId", "readerId")
);
CREATE INDEX "ReaderDisplayReader_readerId_idx" ON "ReaderDisplayReader"("readerId");

CREATE INDEX "AttendanceScan_readerId_receivedAt_idx" ON "AttendanceScan"("readerId", "receivedAt");
