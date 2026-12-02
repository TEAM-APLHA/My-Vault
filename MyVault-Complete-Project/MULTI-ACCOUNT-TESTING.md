# MyVault multi-account verification

## Automated result

`npm test` completed with **24 passed, 0 failed**.

The suite exercised these flows against temporary test accounts and temporary storage:

1. Registration rejects missing or invalid phone numbers, normalizes a 10-digit Indian number, and creates an empty Personal Vault.
2. Account A stores three products, a document, a file, and activity. Account B starts with no products, documents, or notifications, then stores two different products.
3. Logging in as Account A and Account B reloads three and two products respectively.
4. Account B receives 404 for Account A's product PDF, CSV, and attachment; search does not return Account A's product; switching to Account A's Family Vault is rejected with 403.
5. Switching between Personal and Family Vaults changes the API state. The selected workspace survives an HTTP page refresh and a server restart.
6. Accepting a Family Vault invitation does not reveal the owner's personal records. Sharing one selected product copies its linked document and uploaded file with new IDs into the Family Vault.
7. Family members cannot write or upload files while view-only. After the owner grants edit permission, writes are accepted. Revoking access returns the member to their own empty Personal Vault and cuts off shared-file access.
8. A newly registered account can sign out, sign back in with the same password, and restore its empty vault.
9. Ten failed passwords trigger a short cooldown for that email and client only. A second account can still sign in, and login failures do not block registration.
10. Existing scanner, EMI, PDF, CSV, ZIP, password reset, session and mocked invitation-delivery tests remain green.

## Sign-in issue found and fixed

The previous limiter counted every registration and sign-in attempt from the same IP address together. After ten requests, it rejected even a correct password, so one person or account could block other accounts on the same computer. The backend now counts only incorrect passwords and scopes the short cooldown to the client and normalized email address. Successful registration and sign-in do not consume failed-password attempts.

## Notes

- API tests use temporary folders and do not inspect or modify the project's saved `data` folder.
- Resend, Twilio, catalog search and vision-provider requests are mocked; no real email, SMS, product photo or AI request was sent.
- The automated suite verifies the browser source parses and exercises the backend contracts. The UI was not manually clicked through in a desktop/mobile browser during this run.
- The project remains a local JSON application. It does not store server passwords in the browser; the account switcher remembers only account names, emails and IDs. Switching accounts requires signing in again.
