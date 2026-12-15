# YMS scheduler shared drafts (staged prototype only)

This directory is not imported by the dashboard, workflow, or hosting runtime. Contains no user drafts, file data, account identifiers, settings, or credentials. Do not deploy this example directly.

## UI and compatibility

- Newly created drafts are shared by default within the same three authorized YMS accounts, once authenticated and the shared store is available. Label the shelf and composer `團隊共用` and show server-confirmed last editor and update time.
- Compose locally first; on Save, save the current *new* draft to the team store. A failed save preserves local content and shows `僅此裝置，尚未同步`, with a retry. Reopening a recovered local draft never sends its data automatically.
- Do not enumerate, clear, migrate, or upload the existing local draft shelf. No scheduling or publication is triggered by creating, opening, editing, or recovering any draft.
- Require a server-returned revision for subsequent saves. On 409 keep both copies; explicitly offer reload latest, continue locally, or save as a distinct new shared draft. Never silently overwrite. For ambiguous POST responses, the production API must use a client generated scoped idempotency key so retries cannot duplicate records.
- On logout or account switch, cancel pending requests, clear shared draft state and revoke in-memory blob URLs. Server-provided editor name should come from the approved team directory, not user-supplied editor metadata.

## Production security and storage contracts (not implemented here)

- Require the existing YMS server-side verifier, identity audience/issuer/expiry, and an exact allowlist of the same three stable subjects from restricted configuration. Never use frontend storage claims or email text as proof. In cookie mode enforce origin and CSRF; in bearer mode pin CORS to the exact dashboard origin. Check every read/write and every file request. The auth adapter contract includes the trusted `mutationAuthorized` decision.
- Back with private durable structured storage and a private object bucket with all public routes off. Scope every query by team. Store media by opaque random draft/media IDs; keep content type, length, team and draft binding in DB, and verify on every read. Do not store drafts/media in GitHub, Sheets unless separately authorized, public buckets, app bundles, public caches, or signed URLs. Never write draft contents, media identifiers with URL privileges, user tokens or body text into logs.
- Add authenticated server upload and download routes protected by the same three-account gate. Files are immutable, owner-team/draft bound, with magic-byte verification (JPEG, PNG, MP4, QuickTime), maximum 10 files and 12 MiB aggregate per draft, streaming body caps, no response caching, and previews loaded through authorized fetch → temporary browser blob URL. Mobile and desktop previews revoke old URLs on switch/sign-out. Pending uploads get short expiry; remove abandoned media separately after grace period, with DB references checked at deletion. Publishing is an independent explicit action; handoff of an eligible private object to Meta occurs only after existing publish flow's confirmed authorization and must never change draft access.
- Make list responses paginated/summary-only. Limit request body size before JSON parse and strip fields down to allowlisted keys. Add server DB CAS (one UPDATE ... WHERE revision = ? checked in transaction), immutable blob metadata and bounded request rates. The mocked transaction serializes writes for prototype tests only.
- Require auth adapter and private storage independently verified before showing shared status or enabling feature. Test two authorized test users and an unauthorized synthetic fourth on isolated fixtures: cross-device status, conflicts, absent share on rollback, denied file access, no logs/content exposure, and no change to existing personal drafts or publish behavior.

`node prototype/team-scheduler-drafts/service.test.mjs` runs offline synthetic service tests. Staged prototype verifies input and revision handling only; it does not deploy or wire live authentication, durable storage, file uploads, or the editor. 
