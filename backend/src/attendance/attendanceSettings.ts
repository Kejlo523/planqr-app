import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { DEFAULT_ATTENDANCE_CUTOFF_MINUTES } from './timeline';

const minimum = 15;
const maximum = 75;
const step = 5;

export const attendanceCutoffOptions = Array.from(
    { length: (maximum - minimum) / step + 1 }, (_, index) => minimum + index * step,
);
export const attendanceSettingsInput = z.object({
    attendanceCutoffMinutes: z.number().int().min(minimum).max(maximum).multipleOf(step),
});

export async function readAttendanceCutoffMinutes(database: Prisma.TransactionClient) {
    const settings = await database.kantechAttendanceSettings.findUnique({
        where: { id: 1 }, select: { attendanceCutoffMinutes: true },
    });
    return settings?.attendanceCutoffMinutes ?? DEFAULT_ATTENDANCE_CUTOFF_MINUTES;
}

export function saveAttendanceCutoffMinutes(database: Prisma.TransactionClient, attendanceCutoffMinutes: number) {
    return database.kantechAttendanceSettings.upsert({
        where: { id: 1 },
        create: { id: 1, attendanceCutoffMinutes },
        update: { attendanceCutoffMinutes },
        select: { attendanceCutoffMinutes: true },
    });
}
