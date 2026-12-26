# 0008. Keycloak for login, roles in our database

**Status:** Accepted. The Keycloak part is replaced by [0011](0011-built-in-sign-in.md); memberships,
roles and Redis sessions stay as described here.

**Decision.** One Keycloak realm handles passwords, multi-factor login and
recovery. Our database holds memberships, roles and permissions, so one person (such
as a CA) can belong to several companies with a different role in each.

Express runs the OIDC code flow with PKCE and keeps tokens on the server. The
browser gets only a secure, HTTP-only, same-site session cookie, with CSRF
protection. Sessions live in Redis and can be ended at once. Platform staff use a
separate realm.

**Consequences.** Permission changes apply on the next request. Keycloak is one more
service to run, back up and patch.
