export interface AttendanceNotificationScan {
    id: string;
    outcome: string;
    attendanceCutoffMinutes: number;
}

export interface AttendanceNotification {
    id: string;
    outcome: 'opened' | 'attendance_cutoff';
    message: string;
}

export function attendanceNotification(scan: AttendanceNotificationScan): AttendanceNotification | null {
    if (scan.outcome === 'opened') {
        return { id: scan.id, outcome: 'opened', message: 'Lista obecności została otwarta.' };
    }

    if (scan.outcome === 'attendance_cutoff') {
        const minutes = scan.attendanceCutoffMinutes;
        const mod100 = minutes % 100;
        const mod10 = minutes % 10;
        const unit = mod10 === 1 && mod100 !== 11
            ? 'minutę'
            : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
                ? 'minuty'
                : 'minut';
        return {
            id: scan.id,
            outcome: 'attendance_cutoff',
            message: `Zapis obecności kończy się ${minutes} ${unit} przed końcem zajęć. Nie można już otworzyć listy.`,
        };
    }

    return null;
}
