# 0011. Sign-in built into the app instead of Keycloak

**Status:** Accepted on 24 December 2026, at the product owner's request. Replaces the Keycloak
part of [0008](0008-identity-and-sessions.md).

**Decision.** The identity module handles sign-up, sign-in and password reset, with no new
dependency.

- **Accounts** are created only when the link emailed to the address is opened, so every account
  has a confirmed email. Links work once, for 60 minutes. Only a hash of the link is stored.
- **Passwords** have at least 12 characters, and easily guessed ones are refused. They are hashed
  with scrypt (Node's own cryptography; N=2^15, r=8, p=3) and a salt for each person. The hash is
  in its own table, which row-level security limits to that person. Colleagues cannot read it.
- **A new password** ends all of that person's sessions.
- **Privacy.** Sign-up and "forgot password" answer the same whether or not the account exists.
- **Guessing** is limited to 10 tries in 15 minutes for one email from one address, and 100 an
  hour for one email in total. Someone who deliberately uses up the 100 can block that person's
  sign-in for up to an hour. We accept this in exchange for a hard limit on guessing.

**Consequences.** One less service to run, back up and patch. In return we own this code, and
these are ours to build:

- Two-step login: not built yet. The platform staff console needs it (Phase 7); offering it to
  company owners first is recommended.
- A check against lists of leaked passwords, which ASVS asks for: Phase 7. Today only obvious
  patterns are refused.
- Single sign-on with Google or Microsoft, if customers ask.

Accounts made through Keycloak during Phase 1 keep their data. Those people set a password with
"Forgot password".
