# OMNEX GitHub Operator — Owner Runbook

## Submit a proposal

1. Open the OMNEX PWA and connect with the gateway access token.
2. Open the GitHub Operator panel.
3. Enter a new file path under one of the allowed folders: `mobile-web/`, `cloudflare/omnex-mobile-gateway/`, `tests/`, or `docs/`.
4. Enter the pull request title, commit message, and complete UTF-8 file content.
5. Tap **Submit for approval**. The request is saved in D1 as `awaiting_approval`; no GitHub write has happened yet.

## Approve or reject

1. Inspect the exact path, title, commit message and full proposed content in the Owner Approval Queue.
2. Tap **Approve & queue** only when the change is intended. The gateway records the decision and audit event.
3. Tap **Reject** to close the proposal without a repository change.

## What happens after approval

The private GitHub Actions worker checks the queue on its five-minute schedule and claims at most one approved request per run. It creates a unique branch from `main`, writes the proposed file, and opens a draft pull request. The PWA then displays the draft PR link.

## What OMNEX will not do

- Commit directly to `main`.
- Merge a pull request.
- Deploy the PWA or Cloudflare Worker.
- Edit GitHub workflow files.
- Access repository secrets or credentials.
- Execute an unapproved proposal.
- Process more than one approved change in a single worker run.

The owner must review the draft PR and separately decide whether to merge it. Production deployment remains a separate action.
