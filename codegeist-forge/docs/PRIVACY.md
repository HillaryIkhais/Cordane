# Cordane — Privacy and data handling

Cordane is a Jira Forge app for contract-obligation control. This notice describes
what the app stores and what it does **not** do. It applies to the production
installation distributed by installation link.

## What Cordane stores

Cordane uses the Forge app's own key-value store (`storage:app` scope). Records
are scoped to the installation and include:

- Contract identity: counterparty, title, version labels, document reference and
  a SHA-256 hash of the supplied contract text.
- Contract text supplied by the user (pasted or uploaded as `.txt`/`.md`), and
  human-confirmed structured obligation proposals derived from it.
- Controls, owners, acceptance criteria, obligations, and their lifecycle status.
- Evidence references, evidence content (when supplied), content hashes,
  criterion-by-criterion assessments, and human-approval records.
- Amendment impact records, human decisions and reasons, audit receipts, and
  links to Jira remediation issues.
- Atlassian `accountId` values for human approvals, rejections, and audit
  entries. These are stored so the audit trail can name who made a decision.

Data is retained for the life of the installation so that historical evidence
and receipts remain auditable. A stale evidence record is marked invalid but is
not deleted; this is intentional for audit history.

## What Cordane does NOT do

- No paid Forge LLM, no model API calls, and no outbound AI service is used.
  Verification is deterministic and grounded in supplied text.
- No data is sent to a third-party server other than Atlassian services used
  by the Forge platform to run the app.
- Cordane does not make arbitrary legal interpretations. Structured obligation
  proposals are explicitly confirmed by a human before they are committed.
- A Jira issue marked `DONE` is never treated as proof of contractual
  fulfilment.

## Jira access

Cordane requests `read:jira-work`, `write:jira-work`, `read:jira-user` and
`storage:app`. It searches for and creates remediation issues in a Jira project
chosen by the installer, links those issues to controls, and writes an audit
comment containing the contractual obligation. Cordane does not change issue
statuses to claim verification.

## Contact

Questions about this app or its data handling can be sent to
`ikhaishillary@gmail.com`.
