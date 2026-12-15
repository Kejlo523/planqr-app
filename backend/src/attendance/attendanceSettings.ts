import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { DEFAULT_ATTENDANCE_CUTOFF_MINUTES, DEFAULT_ATTENDANCE_OPEN_MINUTES } from './timeline';

const minimum = 15;
const maximum = 75;
const step = 5;

export const attendanceCutoffOptions = Array.from(
    { length: (maximum - minimum) / step + 1 }, (_, index) => minimum + index * step,
);
const openMinimum = 5;
export const MAX_ATTENDANCE_OPEN_MINUTES = 60;
export const attendanceOpenOptions = Array.from(
    { length: (MAX_ATTENDANCE_OPEN_MINUTES - openMinimum) / step + 1 }, (_, index) => openMinimum + index * step,
);
export const attendanceSettingsInput = z.object({
    attendanceCutoffMinutes: z.number().int().min(minimum).max(maximum).multipleOf(step).optional(),
    attendanceOpenMinutes: z.number().int().min(openMinimum).max(MAX_ATTENDANCE_OPEN_MINUTES).multipleOf(step).optional(),
}).refine((value) => value.attendanceCutoffMinutes !== undefined || value.attendanceOpenMinutes !== undefined);

export async function readAttendanceCutoffMinutes(database: Prisma.TransactionClient) {
    const settings = await database.kantechAttendanceSettings.findUnique({
        where: { id: 1 }, select: { attendanceCutoffMinutes: true },
    });
    return settings?.attendanceCutoffMinutes ?? DEFAULT_ATTENDANCE_CUTOFF_MINUTES;
}

export async function readAttendanceOpenMinutes(database: Prisma.TransactionClient) {
    const settings = await database.kantechAttendanceSettings.findUnique({
        where: { id: 1 }, select: { attendanceOpenMinutes: true },
    });
    return settings?.attendanceOpenMinutes ?? DEFAULT_ATTENDANCE_OPEN_MINUTES;
}

export async function saveAttendanceSettings(
    database: PrismaClient,
    values: z.infer<typeof attendanceSettingsInput>,
) {
    return database.kantechAttendanceSettings.upsert({
        where: { id: 1 },
        create: {
            id: 1,
            attendanceCutoffMinutes: values.attendanceCutoffMinutes ?? DEFAULT_ATTENDANCE_CUTOFF_MINUTES,
            attendanceOpenMinutes: values.attendanceOpenMinutes ?? DEFAULT_ATTENDANCE_OPEN_MINUTES,
        },
        update: {
            ...(values.attendanceCutoffMinutes === undefined ? {} : { attendanceCutoffMinutes: values.attendanceCutoffMinutes }),
            ...(values.attendanceOpenMinutes === undefined ? {} : { attendanceOpenMinutes: values.attendanceOpenMinutes }),
        },
        select: { attendanceCutoffMinutes: true, attendanceOpenMinutes: true },
    });
}
