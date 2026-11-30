export interface LdapDirectoryUser {
    username: string;
    displayName: string;
    givenName: string;
    surname: string;
    title: string;
    email: string;
}

// PlanQR identifies students as s<album>, while the ZUT directory stores them as <letters><album>.
export const planqrStudentLogin = /^s([0-9]{3,})$/;

/**
 * Maps PlanQR student logins to directory entries found by album number.
 * A login is matched only when exactly one entry's uid is letters followed by that exact album number.
 */
export const matchStudentsByAlbum = (logins: string[], entries: LdapDirectoryUser[]) => {
    const matches = new Map<string, LdapDirectoryUser>();
    let ambiguous = 0;

    for (const login of logins) {
        const album = planqrStudentLogin.exec(login)?.[1];
        if (!album) {
            continue;
        }

        const uidPattern = new RegExp(`^[a-z]+${album}$`);
        const candidates = entries.filter((entry) => uidPattern.test(entry.username));
        if (candidates.length === 1) {
            matches.set(login, { ...candidates[0], username: login });
        } else if (candidates.length > 1) {
            ambiguous += 1;
        }
    }

    return { matches, ambiguous };
};
