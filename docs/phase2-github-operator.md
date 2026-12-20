# OMNEX GitHub Operator — Phase 2

## Scope

The first external tool is a GitHub Operator that prepares a change proposal, waits for explicit owner approval, and then opens a **draft pull request**. It never commits directly to `main`, merges a pull request, deploys, or edits workflow files.

## Request lifecycle

1. The mobile console submits a bounded create/update-file request.
2. The gateway validates the repository path, file size, operation, base ref and (for updates) expected blob SHA.
3. The request is persisted in D1 as `awaiting_approval`.
4. The owner reviews the exact path, operation and proposed content/diff in the console.
5. Only an explicit approval changes the request to `approved`.
6. A private GitHub Actions worker claims one approved request using the existing worker token.
7. The worker creates a uniquely named branch from the approved base ref, writes the file with GitHub's API, and opens a draft pull request.
8. The gateway stores the PR URL, branch and status in D1 and writes an audit event.

## Security boundaries

- Mobile API requires the existing gateway bearer token.
- Internal claim/status APIs require the separate worker token and worker identity.
- Exact repository is fixed to `addachai03-stack/OMNEX-Mobile-`; no user-supplied repository owner/name.
- Allowed paths are limited to `mobile-web/`, `cloudflare/omnex-mobile-gateway/`, `tests/` and `docs/`.
- `.github/workflows/`, secret files, environment files, symlinks, binary payloads and oversized files are blocked.
- One request per worker run; atomic claim prevents duplicate processing.
- GitHub Actions uses its short-lived `GITHUB_TOKEN` with only `contents: write` and `pull-requests: write`.
- Changes are made on a separate branch and submitted as a draft PR. No automatic merge or production deploy.
- Every approval, rejection, claim, completion and failure is audit logged.
- Full autonomy remains disabled.

## Rollout gates

1. Add the D1 table with the migration in `cloudflare/omnex-mobile-gateway/migrations/0002_github_operator.sql`.
2. Implement and test the gateway routes.
3. Add the GitHub Actions operator worker and unit tests.
4. Add the PWA proposal/review UI.
5. Deploy the gateway and PWA only after tests pass; production deployment remains a separate approval.
