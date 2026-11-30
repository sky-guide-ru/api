# Browser accounts and saved progress

Password accounts keep their existing session format and roles. Discord sign-in creates a separate `player` identity;
matching a password account's Minecraft name never grants its role, owner pages, private history or AI access.
Own-profile writes additionally compare the verified UUID with the actual viewed UUID (including recycled names).
Discord accounts share the guest per-IP browsing quota, including implicit home views and comparison requests.
They receive profile/price notifications from `/api/stream`, but never the owner advisor’s `live` events.
Password accounts keep their existing browsing and event permissions.

The owner enters Application ID and Client Secret in **Владельцу → Discord-бот**. The form shows the exact redirect URL
to register in the bot application's OAuth2 Redirects. Configuration is persisted atomically with mode 0600 in
`data/discord-oauth.json`; reads return only client ID, redirect URL and a secret-present flag. Legacy configuration is
accepted as a fallback; new setup does not require editing environment files.

OAuth uses only `identify`. A random single-use state is tied to an HttpOnly/SameSite cookie and expires after ten
minutes. A short-lived pending identity can submit a Minecraft name but cannot access preferences. Hypixel's Discord
username must match (case-insensitively; legacy tags require their discriminator). Positive lookups are cached for one
minute. Attempts are limited, tokens are discarded/revoked, provider errors and malformed bodies never echo secrets.

`data/public-accounts.json` stores Discord ID/username, UUID/name bindings, hashes of random 30-day session IDs and
per-UUID preference documents. Cookies are HttpOnly/SameSite=Lax and Secure on the configured HTTPS origin. Logout
revokes the session. A UUID cannot silently move between Discord IDs, nor can an established Discord ID switch UUIDs.
Corrupt identity files fail startup rather than silently resetting bindings.

`/v1/account/preferences` uses browser sessions, not public API keys. The authenticated identity determines the UUID;
request bodies cannot choose another user. Profile entries include the immutable SkyBlock profile ID. Normal writes
require the current document revision; conflicts return 409 with the current document. Imports only fill absent nodes,
so another browser cannot resurrect removal tombstones. Objects merge per field and favorites per item. The browser
keeps a guest snapshot and persists unsent edits before requesting a sync, retries on reconnect/focus, and only queues
fields that actually changed. A newer edit to a different checkbox is not overwritten by a stale object snapshot.

The client uploads an explicit allowlist of progress/preferences. Profile caches, consent decisions, survey drafts,
owner credentials and session data are excluded. Body/document/node limits bound storage growth; a failed write retains
the local pending queue. When browser storage is denied, current-tab memory remains usable and the UI explains that
local marks cannot survive closing the page.

Legacy profile-scoped hidden steps/cart and existing soul marks are imported without deleting source files. The old
UUID-only Fairy/Rift marks are assigned once to the selected profile; the server remembers that assignment across
devices, preventing copies into other profiles. New marks always use nickname + resolved profile ID locally and
UUID + profile ID on the server.

Tests use synthetic identities and injected Discord/Hypixel replies. No real Discord authorization, role changes,
messages or production data are involved. `account-access.test.js` also starts the real API entry point to verify
that a recycled owner nickname cannot obtain profile-write or administrator access.
