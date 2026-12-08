ALTER TABLE "KantechAttendanceSettings"
    ADD COLUMN "attendanceOpenMinutes" INTEGER NOT NULL DEFAULT 15
        CHECK ("attendanceOpenMinutes" BETWEEN 5 AND 60 AND "attendanceOpenMinutes" % 5 = 0);

ALTER TABLE "AttendanceScan"
    ADD COLUMN "attendanceOpenMinutes" INTEGER NOT NULL DEFAULT 30
        CHECK ("attendanceOpenMinutes" BETWEEN 5 AND 60 AND "attendanceOpenMinutes" % 5 = 0);

ALTER TABLE "AttendanceScan"
    ADD COLUMN "selectedAt" TIMESTAMPTZ(3);
