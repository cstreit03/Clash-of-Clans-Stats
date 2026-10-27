/**
 * Accounts (stub, replaced by the accounts work).
 *
 * requireRole(req, env, roles) resolves to { tag, name, role } for a signed-in
 * user whose current in-clan role is in `roles`, or throws an Error with
 * .status 401 (not signed in) or 403 (not allowed). The real version also
 * checks CSRF on non-GET requests. Until accounts exist, nobody is signed in.
 */
export async function requireRole(req, env, roles) {
    throw Object.assign(new Error('Sign in as a Leader or Co-Leader to save.'), { status: 401 });
}
