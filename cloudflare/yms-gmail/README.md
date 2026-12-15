# Staging only: YMS brand Gmail

This directory does not wire a live dashboard tab, create an Apps Script web app, or grant any mailbox access. No live data is used by tests.

Proposed deployment (requires separate approval): an isolated Cloudflare Worker, restricted to the exact dashboard origin, alongside a dedicated Google web OAuth client for this brand feature. Apps Script's execute-as-owner setting would give every call the deployer's identity; do not reuse the existing three-user Apps Script as a mailbox proxy. For this feature, never add the Gmail permission to the dashboard's general sign-in. The separate, on-click Google consent prompts only the verified brand user, keeps the short-lived token in JS memory, forwards it only to the configured worker, and does not request/persist refresh tokens.

Operator configure on worker: GMAIL_ORIGIN (exact HTTPS dashboard origin), GMAIL_CLIENT_ID (dedicated OAuth client), GMAIL_OWNER_EMAIL (yeemianselect@gmail.com), GMAIL_OWNER_SUB (verified stable Google subject read from the brand user's documented OpenID Connect identity). Never put the worker's configuration credentials, Google authorization results, or mailbox content in Git, storage, logs, caching, analytics, or query strings on YMS. The browser's Google provider uses token introspection with Google only. Before opening the tab connect the UI lifecycle to live session updates: pass in the existing verified Google identity object, and call cleanup on logout, account change, or navigation. Make the initial hidden route fail closed until provider/client configuration is approved and proven.

The backend checks authorized OAuth audience, required scope, access-token lifetime, and verified identity against the pinned email AND stable subject before any Gmail API call. Use staged browser actions: inspect inbox read-only; mark read/unread explicitly; confirm exact reply target/content; move to trash (no permanent delete). It rejects custom recipients, stale reply targets, invalid MIME threading, and mass actions; no HTML or remote pixels are rendered. HTML-only body/attachments must be opened in Gmail. No content is indexed by the dashboard or cached locally. Provider/network failure is not proof a send failed; the interface instructs checking Sent before retry.

Google OAuth classifies gmail.modify as restricted. Determine the dedicated app's consent/verification requirements and a permissible test or other status before going live. Server transit of restricted data may entail security assessment depending on Google policy/exemptions. Don't deploy a public unauthenticated preview with real Gmail access, or request the full mail.google.com scope just to trash messages.

Primary documentation:
- https://developers.google.com/workspace/gmail/api/auth/scopes
- https://developers.google.com/workspace/gmail/api/guides/threads
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/trash
- https://developers.google.com/apps-script/guides/web
- https://developers.google.com/identity/openid-connect/openid-connect

Run backend fixture: `node --test cloudflare/yms-gmail/mail.test.mjs`.
