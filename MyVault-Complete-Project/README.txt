MyVault — complete local project
================================

Run MyVault on Windows
----------------------
1. Install Node.js 18 or later.
2. Extract the project ZIP to a folder you can write to.
3. Double-click start-server.bat, or open PowerShell in the project folder and run: npm start
4. Open the localhost address printed in the server window (normally http://localhost:8000). If that port is occupied, the server tries the next one.
5. Sign in or create an account using your name, email, phone number and password. Keep the data folder; it contains your accounts, vault records, sessions and uploaded files.

Check the project
-----------------
Run `npm test` from the project folder. The API, PDF structure, search, account/session behavior, invitation acceptance/rejection/expiry, permissions, and provider request formats are covered by automated tests. Provider calls are mocked in tests; no email or SMS is sent during testing.

Features repaired in this update
--------------------------------
- Universal product scanner: browser camera and image decoding for EAN-8/13, UPC-A/E, Code 128/39, QR and Data Matrix where supported; manual entry remains available. Code lookup checks UPCitemdb and Open Food Facts. Optional Google Programmable Search adds web result candidates. Product photos can be sent to a configured OpenAI vision model only after the user explicitly consents. All results are unverified suggestions until reviewed and saved.
- Scanner review includes editable product, technical, purchase, warranty, insurance and EMI fields; source links and retrieval details are preserved. Uploaded product photos, invoices, warranty files and policy documents are associated with the saved account. A duplicate warning checks barcode, serial and IMEI values.
- Product detail PDF and CSV downloads include the scanner fields and information sources. CSV formula-like text is escaped for spreadsheet programs.
- Global search finds case-insensitive partial matches in saved product names, brands, categories, models, serial numbers, IMEIs, purchase and warranty details, and linked EMI, insurance, maintenance and documents. Select a result to see the product details.
- Family invitations have a secure one-use link, a preview with inviter and vault information, Accept and Reject actions, seven-day expiry, status tracking, duplicate prevention, member removal, and owner-managed permission for members to invite others.
- Product details download as a formatted PDF to the browser's normal Downloads folder. Saved JPG/PNG product photos are included when available. Use Download original beside a receipt/warranty document to preserve its uploaded format.
- Login uses salted scrypt hashes, case-insensitive email lookup and persisted seven-day HttpOnly sessions. Existing account and vault files are retained. Forgot Password sends a single-use 30-minute reset link when Resend email delivery is configured.
- Search, PDF and original-file downloads require a signed-in account and use that account's vault scope.

Configure real email and SMS delivery
------------------------------------
1. Copy `.env.example` to `.env` in the project folder.
2. Set `MYVAULT_APP_URL` to a public HTTPS URL recipients can open. A localhost URL works only on the computer running MyVault and is rejected for direct delivery.
3. For email invitations and password resets, set `RESEND_API_KEY` and a verified `RESEND_FROM` sender address in Resend.
4. For SMS invitations, set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` to an SMS-enabled Twilio sender in E.164 format, such as `+15551234567`.
5. Restart MyVault. The Family Vault page reports whether direct email/SMS delivery is configured. If it is not configured, the app reports that it only created a link; it does not claim that a message was sent. Do not put credentials in browser code or share the `.env` file.

Password reset reuses the Resend sender settings. Without a verified sender and public HTTPS URL, the reset page reports that email is not configured instead of pretending an email was sent.

Configure product scanning
--------------------------
1. Camera barcode scanning and manual product entry need no API key. Camera access requires the browser's permission and localhost or HTTPS. Native browser decoding works offline when supported. Some browsers use the ZXing library loaded from a CDN the first time, so that fallback needs internet access.
2. Barcode lookup calls UPCitemdb and Open Food Facts from the server. UPCitemdb's trial has a daily request limit; add `UPCITEMDB_USER_KEY` and its `UPCITEMDB_KEY_TYPE` for a paid account if needed. Open Food Facts community data may be incomplete.
3. For photo identification, add `OPENAI_API_KEY` to the server `.env`. The browser shows a consent checkbox and sends an image only after the user chooses “Identify with AI.” The model can suggest visible product details; it cannot establish official specifications or warranty coverage. `MYVAULT_VISION_MODEL` can select another compatible vision model.
4. Optional Google Programmable Search candidates require both `GOOGLE_CSE_API_KEY` and `GOOGLE_CSE_ID`. Search result snippets are low-confidence references, not verified manufacturer data.
5. Copy `.env.example` to `.env` and restart the server after changing provider settings. Never put provider keys in HTML or browser JavaScript.

The scanner reports sources, retrieval times, confidence and unverified status. It never treats purchase price, seller, purchase date, warranty, insurance or EMI as barcode facts. QR URLs are inspected for embedded product identifiers and are not opened automatically. Serial numbers and IMEIs are not sent to public lookup providers. Offline scans can be saved to this browser's local account; they do not automatically synchronize into a different server account.

Provider documentation: UPCitemdb (`https://devs.upcitemdb.com/`), Open Food Facts (`https://openfoodfacts.github.io/documentation/docs/Product-Opener/v2/products/get-product-by-code/`), Google Programmable Search (`https://developers.google.com/custom-search/v1/overview`) and OpenAI vision (`https://developers.openai.com/api/docs/guides/images-vision`).

Data and compatibility
----------------------
- Accounts and salted password hashes remain in `data/accounts.json`; product records stay in `data/users/<account-id>/vault.json`; uploaded files remain in `data/users/<account-id>/files/`.
- No account or vault migration is required. Existing scrypt hashes continue to work. `data/sessions.json` stores only SHA-256 hashes of session tokens so sessions survive server restarts; logout revokes a session.
- Never delete the data folder to update the app. `MyVault-Complete-Project.zip` includes a sanitized `data/accounts.json` so the existing email/password accounts can sign in after extraction. It excludes product vaults, uploaded files, active sessions, and real provider secrets; those vaults start empty in the download. Keep the ZIP private because it contains profile details and salted password hashes.
- The app is a local, single-process project. Do not expose it directly to the public internet. A production deployment needs a database, object storage, HTTPS, backups, and additional operational security.
- Camera scanning requires browser permission and localhost/HTTPS. Barcode/catalog/OCR helpers load external libraries and need internet access; verify OCR suggestions before saving.
- Earlier browser-only attachments may still exist only in that browser's IndexedDB. Re-upload them in Document Vault to make them available to the server and family members.

Project files
-------------
- `index.html`, `myvault-upgrade.js`, `scanner-upgrade.js`, `emi-validation.js`: MyVault interface and browser workflows.
- `server.js`: local server entry point and `.env` loader.
- `server/app.js`: authenticated API and static file server.
- `server/services/auth-service.js`: registration, login, persistent sessions, password change and reset.
- `server/services/pdf-service.js`: formatted product PDF generation.
- `server/services/product-scanner.js`: barcode catalog lookups and optional server-side vision identification.
- `server/repositories/json-store.js`: account, session, vault and attachment storage.
- `test/`: API, PDF, EMI and export regression tests.
- `ARCHITECTURE.md`, `FEATURE-AUDIT.md`, `MULTI-ACCOUNT-TESTING.md`, `ACCOUNT-READY-DOWNLOAD.txt`: current design, results, known limits and account-ready download notes.
- `start-server.bat`: Windows launcher.

Multi-account and Family Vaults
------------------------------
- The profile card opens an account switcher with the signed-in profile, its workspaces, and account names used on this device. Switching accounts asks for the selected account password and then reloads that account’s server records. The browser stores only account labels and emails, never passwords or session tokens.
- Every new profile starts with an empty Personal Vault. There are no automatically inserted sample products, invoices, documents, warranties, insurance policies, EMI plans, maintenance records, notifications or family members. The initial dashboard shows zero counts and Add, Scan and Upload actions.
- Personal Vault and Family Vault use separate storage IDs. Accepting a family invitation does not reveal the owner’s personal products. The owner can share a selected product; MyVault copies its linked documents and attachments, EMI, insurance and maintenance records into the separate Family Vault.
- Family members start with view-only access. The owner can grant edit access and invite permission independently. The API enforces these permissions even if someone bypasses the website controls.
- Existing server-side accounts and personal vault files are retained. Legacy `myvault.json` files migrate in place for the same account. Old unscoped browser product caches are not loaded into any account. Previously stored unscoped browser attachments remain in browser storage but must be re-uploaded by the account that owns them.
- Run `npm test` to verify empty registration, account switching, refresh persistence, private API/file exports, and family sharing/permissions along with the existing scanner, EMI, PDF and download checks.
