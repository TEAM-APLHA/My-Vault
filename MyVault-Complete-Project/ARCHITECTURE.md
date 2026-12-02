# MyVault backend architecture

## Request and data flow

```text
Browser UI
  ├── /api/auth/*                         login, account, password and session flows
  ├── /api/workspaces/*                    list and switch authorized vault workspaces
  ├── /api/state and /api/search          private product and vault records
  ├── /api/products/:id/details.pdf       formatted product PDF download
  ├── /api/products/:id/details.csv       product record and source export
  ├── /api/scanner/*                      protected barcode lookup, catalog search and optional vision identification
  ├── /api/files/:key                     authenticated original file preview/download
  └── /api/family/*                       invite preview, delivery, accept, reject, access and selected-product sharing
                 │
                 ▼
server.js                 local HTTP entry point and .env loader
server/app.js              routes, validation, provider integration and response headers
  ├── services/auth-service.js             scrypt credentials and persisted sessions
  ├── services/pdf-service.js              dependency-free PDF and uploaded image rendering
  ├── services/product-scanner.js           scan classification, catalog adapters and optional vision adapter
  └── repositories/json-store.js            atomic JSON and private binary storage
                 │
  └── data/
                     accounts.json
                     sessions.json
                     users/<account-id>/vault.json
                     users/<account-id>/files/<file-key>.bin + metadata
                     users/<family-workspace-id>/vault.json
                     users/<family-workspace-id>/files/<file-key>.bin + metadata
```

## Account and session security

- New passwords use salted scrypt (`scrypt-v1`). Existing records with the previous `salt` and 64-byte scrypt `hash` fields remain valid; no account reset or password migration is needed.
- Email is trimmed and compared case-insensitively. Passwords are never stored in plain text.
- The browser receives a random HttpOnly, SameSite cookie. The repository stores only its SHA-256 token hash and seven-day expiry in `data/sessions.json`. Logout deletes the server record and clears the cookie. A server restart no longer loses sessions.
- Password reset tokens are random, stored as hashes, expire after 30 minutes, and are removed after one use. Resend sends reset links only when a verified sender and a public HTTPS `MYVAULT_APP_URL` are configured. Responses do not reveal whether an email has an account.
- Search, PDF/CSV exports, document downloads, scanner records and vault changes require a current session and use the session's validated active workspace ID. Every record collection and attachment is read from that workspace's own storage directory; submitted record owner/workspace IDs are overwritten by the server.

## Multi-account and workspace switching

- A browser session is bound to one authenticated account. Switching accounts starts a normal email/password sign-in for the selected account; the browser never changes a displayed name to impersonate another user. A successful sign-in replaces the active session cookie and the UI reloads all data from that account.
- The sidebar remembers only account names, email addresses, and IDs in browser local storage. It never stores passwords or session tokens. “Manage accounts” removes only those remembered labels; it does not delete server accounts or vault records.
- Each server session stores its selected `activeWorkspaceId`. `/api/workspaces` lists only the signed-in user's Personal Vault, their own Family Vault, and accepted Family Vault memberships. `/api/workspaces/switch` rejects any other ID. Refreshing the browser restores the selected workspace from the authenticated session.
- Registration requires name, email, phone number and a password of at least 10 characters. The API normalizes 10-digit Indian phone numbers to `+91…`, accepts valid international E.164 numbers, rejects invalid numbers and duplicate email addresses, and creates an explicit empty Personal Vault.
- New Personal Vaults contain empty product, document, EMI, insurance, maintenance, notification, and activity lists. The website no longer bootstraps sample products or reads old unscoped browser product caches. Account-specific browser-only vaults and legacy browser attachments use account/workspace-scoped keys.
- Existing account and personal vault files are not deleted or reassigned. Older server-side `myvault.json` files are migrated into the same account's `vault.json` on read. Previously unscoped browser-only attachments remain in IndexedDB but are not automatically shown to a different account; re-upload them from the account that owns them.

## Product search and downloads

- `GET /api/search?q=...` requires sign-in, limits query length and returns matching products plus linked EMI, insurance, maintenance and document metadata. Matches are case-insensitive partial text across product name, brand, category, model, serial, IMEI, seller, purchase/warranty details and linked records.
- `GET /api/products/:id/details.pdf` returns `application/pdf` with `Content-Disposition: attachment`. The PDF contains product, purchase, warranty, insurance, EMI, document and maintenance details. Stored uploaded JPEG/PNG product photos are embedded when available. It does not fetch arbitrary remote image URLs.
- `GET /api/files/:key?download=1` returns the original uploaded bytes, MIME type and filename as an attachment. Without `download=1`, the same private file can be previewed inline.

## Product scanner flow

- Camera frames and uploaded barcode images are decoded in the browser with `BarcodeDetector` when supported and ZXing as a network-loaded fallback. Supported formats depend on the browser/device decoder. Manual entry is always available. Offline scanning decodes locally; browser-only accounts save into that browser and do not automatically synchronize to a server account.
- Authenticated `/api/scanner/lookup` classifies barcode, ISBN, QR URL, serial and IMEI data. QR destinations are parsed only; MyVault never requests the destination. Serial numbers and IMEIs are not forwarded to product catalogs. Barcode lookups use modular UPCitemdb and Open Food Facts adapters. Optional Google Programmable Search returns low-confidence candidate snippets.
- Photo identification uses `/api/scanner/identify` and a server-only OpenAI key. The browser requires explicit consent before sending the selected photo. The service checks image MIME, signature and size, requires structured output, marks suggestions unverified, then optionally searches catalogs using suggested name/model. No provider key is embedded in browser code.
- The user reviews and edits all suggestions before save. Source references, per-field provenance, scan history, uploaded files and associated EMI/insurance/document records are stored within the authenticated vault. PDF and CSV endpoints export the record and related details. Provider results are not proof of authenticity or official specifications.
- Scanner provider actions are authenticated and limited to 12 per user per minute in this single process. This in-memory limit is a local-app safeguard, not distributed production rate limiting.

## Family invitation flow

- The owner or a member explicitly granted invite permission can create a one-use invitation. The invitation stores a SHA-256 token hash, inviter, status and seven-day expiry. Duplicate pending invitations are blocked.
- The public token preview reveals the inviter, vault name, product count, expiry and delivery method. It never returns products or documents. Recipients can accept after sign-in or reject with the bearer link.
- Email links are locked to the invited email. SMS links are bearer links: anyone holding the private link can accept after signing in. The phone number itself is not verified by MyVault because this project has no phone-auth provider.
- A Family Vault has its own workspace ID, vault file, and attachment directory. Accepting an invite does not expose or merge the owner's Personal Vault. A new Family Vault starts empty.
- The owner can share a selected Personal Vault product. MyVault copies that product, its linked documents/files, EMI, insurance and maintenance records into the Family Vault with new record IDs and file keys. The Personal Vault copy is not changed. Re-sharing the same product is rejected.
- Accepted members start with view-only access. The owner can grant edit and invite permissions independently. API writes and file uploads/deletions are rejected for view-only members, even if the UI is bypassed. Removing a member revokes Family Vault access on the next request; their Personal Vault remains separate.
- Resend handles email; Twilio handles SMS. Both require credentials in `.env` and a recipient-reachable public HTTPS URL. When delivery is unavailable, MyVault reports that the link is ready and does not claim that a message was sent.

## Storage and compatibility

- JSON writes use a temporary file and atomic rename. Attachment bytes are stored separately with private file permissions.
- Existing `data/accounts.json`, personal `data/users/*/vault.json`, attachment files and legacy `myvault.json` records are preserved. New Family Vault IDs are stored separately; old personal records are never copied into a new family workspace automatically. The JSON store creates `sessions.json` as users sign in; there is no destructive database migration.
- The project is intentionally dependency-free and designed for one local server process. A public multi-user deployment should use a transactional database, object storage, HTTPS, backups, persistent secret management, and stronger distributed rate limiting.

## Run and verify

- Start with `start-server.bat` or `npm start`; open the localhost URL printed by the server.
- Run `npm test` for API, account/workspace isolation and switching, search, family sharing/permissions, PDF, EMI and export regression checks.
- Provider tests mock Resend and Twilio request/response shapes. Real email/SMS delivery must be verified with the user's configured provider account and public HTTPS deployment.
