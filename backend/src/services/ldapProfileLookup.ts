import { LdapDirectoryService } from './ldapDirectoryService';
import { findCachedLdapUsersByUsername, upsertCachedLdapUser } from './ldapUserCacheService';

export type LdapProfile = { displayName: string; givenName: string | null; surname: string | null };

const directory = new LdapDirectoryService();
const nextProfileLookup = new Map<string, number>();

/**
 * Reads names for PlanQR logins from the LDAP cache and looks up missing ones in the directory.
 * A login that could not be found is retried at most every five minutes.
 */
export async function findLdapProfiles(logins: Iterable<string>) {
    const usernames = [...new Set(logins)];
    const profiles = new Map<string, LdapProfile>(await findCachedLdapUsersByUsername(usernames));
    if (!directory.canLookupUsers()) return profiles;
    const now = Date.now();
    for (const [username, retryAt] of nextProfileLookup) {
        if (retryAt <= now) nextProfileLookup.delete(username);
    }
    const missing = usernames.filter((username) => {
        const profile = profiles.get(username);
        return !profile?.givenName && !profile?.surname && !nextProfileLookup.has(username);
    });
    if (missing.length) {
        for (const username of missing) nextProfileLookup.set(username, now + 5 * 60_000);
        try {
            for (const [username, profile] of await directory.findUsers(missing)) {
                profiles.set(username, profile);
                await upsertCachedLdapUser(profile);
            }
        } catch {
            console.error('[Attendance] LDAP participant lookup is unavailable.');
        }
    }
    return profiles;
}
