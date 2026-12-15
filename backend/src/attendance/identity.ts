import type { AttendanceCard, LdapUser } from '@prisma/client';
import { normalizeCardLogin } from './cardAlias';

const studentCardLogin = /^[sz]([0-9]+)$/;
const lecturerLogin = /^[a-z][a-z-]{2,}$/;

export const participantAlbum = (login: string) =>
    /^[0-9]+$/.test(login) ? login : studentCardLogin.exec(login)?.[1] ?? null;

export function attendanceIdentity(alias: string, card?: AttendanceCard, profile?: LdapUser | null) {
    if (card) {
        const isLecturer = Boolean(card.scheduleId);
        const mappedLogin = normalizeCardLogin(card.login);
        const album = isLecturer ? null : participantAlbum(mappedLogin);
        const login = album ? 's' + album : mappedLogin;
        return { ...card, login, album: album ?? card.album, isLecturer };
    }
    const observedLogin = normalizeCardLogin(alias);
    if (profile?.isActive === 0) return null;
    const album = studentCardLogin.exec(observedLogin)?.[1] ?? null;
    const login = album ? 's' + album : observedLogin;
    const isLecturer = !album && profile?.title?.toLowerCase() !== 'student' &&
        (lecturerLogin.test(login) || Boolean(profile?.givenName && profile.surname));
    if (!isLecturer && !album) return null;
    return { alias: observedLogin, login, name: profile?.displayName || login, album, scheduleId: null, isLecturer };
}
