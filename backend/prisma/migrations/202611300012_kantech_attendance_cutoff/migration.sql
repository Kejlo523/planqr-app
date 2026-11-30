CREATE TABLE "KantechAttendanceSettings" (
    "id" INTEGER NOT NULL PRIMARY KEY CHECK ("id" = 1),
    "attendanceCutoffMinutes" INTEGER NOT NULL DEFAULT 30
        CHECK ("attendanceCutoffMinutes" BETWEEN 15 AND 75 AND "attendanceCutoffMinutes" % 5 = 0)
);

ALTER TABLE "AttendanceScan" ADD COLUMN "attendanceCutoffMinutes" INTEGER NOT NULL DEFAULT 30;
