export function shouldRemoveProjectedMember(
    login: string, manual: boolean, removed: boolean,
    projectedLogins: ReadonlySet<string>, retainedLogins: ReadonlySet<string>,
) {
    return !manual && !removed && !projectedLogins.has(login) && !retainedLogins.has(login);
}
