# Platform handoff · 5 December 2026

**Resume at shared staging and harness integration.** The platform, web app and SQLite migration are on `origin/platform/irfan`. The last verified application commit is `a99e313`. All tasks in the SQLite Orca run completed. Shared staging has yet to be deployed, and the team has yet to run the full flow with both real harnesses.

## Combined application in the platform worktree

Local `platform/irfan` includes the frontend redesign (`347c8db`), seller agent (`5289125`) and buyer harness (`91c2118`) together at `00fcaed`. The combined source passed 10 buyer, 9 seller, 8 platform and 3 web tests, platform type checking and the web production build. The buyer harness uses PostgreSQL for its own job queue and exposes an authenticated `POST /internal/jobs` dispatcher endpoint. For the next end-to-end test, connect new buyer requests to that endpoint and have the seller record offers against the same platform negotiation. See the [buyer harness](../buyer-harness/README.md) and the seller integration check below.

## What works

Fastify serves role-scoped REST endpoints from a durable SQLite database. Next.js provides separate buyer and seller workspaces. A seller publishes a listing and supplies slots. A buyer creates a request, reviews exact terms, approves a deal, and books a meetup. The seller receives an inbox notification and both participants can download ICS files.

A clean copy passed eight platform tests, three web tests, TypeScript checks and the production web build on Node 24.16.0. The SQLite browser rehearsal used separate buyer and seller sessions and a script acting as the two agents. It verified an RM149 budget, rejection of a stale offer, approval at RM129, booking and both calendar downloads. Re-run the checks after changes. The audit found 30 of 67 specified operations present, including partial implementations. [Spec coverage](SPEC-COVERAGE.md) · [Engineering spec](../Marketplace%20Agent%20Platform%20Spec.md) · [Product idea](../IDEA.md)

## Local seller integration check

The local branch `integration/seller-platform-local` merges seller commit `5289125` with platform commit `be4fc07` without conflicts. Its 9 seller, 8 platform and 3 web tests passed, as did platform type checking and the web production build.

An HTTP check ran both services against isolated demo data with offline model responses. Fastify matched the standing lamp and opened a negotiation. The seller quoted RM150 for its own headphones but returned `listing_not_found` for the platform lamp ID. Fastify returned HTTP 404 for the seller-issued offer ID, and the negotiation history contained only the buyer proposal.

For the next seller test, pass the platform negotiation ID to the seller, read the listing with its scoped platform credential and post the firm offer to that negotiation. Use the resulting platform offer ID for buyer approval. After approval, the seller needs the platform deal ID and seller-authorized slots to propose meetup options. The standalone seller fixture currently owns its own IDs and receipts.

## Ownership and next decisions

1. **Platform — shared staging.** Run one Fastify API on a persistent local volume and point the web app and both harnesses at it. Set `SQLITE_PATH` to the database file on that volume and `PLATFORM_URL` on the web server. Verify restart persistence and restore a backup to a separate file before relying on the host. The previous local PostgreSQL source was retained at cutover. [Deployment](README.md#deploy-with-sqlite) · [Legacy data import](db/IMPORT.md)
2. **Joint — agree on handoffs.** Decide with the harness owners how the buyer worker receives a new `buyerRequestId` and how the seller receives an approved `dealId`. The platform currently saves the request and the approval. Peer communication, bargaining and agent recovery belong to the harness teams. The proposed platform work is durable dispatch with retries and automatic UI refresh. Confirm the delivery contract before implementing it. [Harness guide](HARNESS.md)
3. **Joint acceptance.** From the UI, request a lamp under RM149, have the real harnesses return an RM129 offer, approve it, choose a slot and check the seller inbox. Repeat with one worker restarted mid-flow. Success means one deal and one booking without manually passing IDs.
4. **Later platform milestones.** Replace seeded sign-in with account provisioning, revocable sessions and scoped agent credentials. Follow with verified voice approval, seller media uploads and calendar-provider sync. Use the spec audit for the remaining gaps.

## Using Orca as coordinator

Irfan prefers explicit model and effort choices. Give a worker a bounded file area, the shared contract, its dependencies and a concrete acceptance check. Reuse an existing worktree when resuming its task. The coordinator reviews the diff, integrates the commits on `platform/irfan`, and tests the combined flow.

| Work | Previous effective assignment |
|---|---|
| Account boundaries and cross-process transaction correctness | Codex Astra for the difficult part, medium or high effort |
| API routes, feature screens, import and focused tests | Codex Sol, medium by default and high for concurrency or recovery |
| Screen layout, responsive behavior and reference-image work | Terra for the visual shell, followed by coordinator browser review |

Pi is also available when its local provider list includes a suitable model. Check availability with `orca agent models --agent pi --environment local`. For Codex, pass `--model` and `--effort` at dispatch; the default previously launched every worker on Astra.

Historical Orca runs on Irfan's host:

| Run | Delivered |
|---|---|
| `run_e4a198bb238b` | Platform foundation, transactions, meetups |
| `run_95a78d4cf773` | Next.js shell, buyer and seller workspaces, dashboard API |
| `run_f2bc796a8531` | SQLite core, offers, meetups and PostgreSQL importer |

On resumption, inspect `orca orchestration run-current` and `orca orchestration task-list --environment local --run <run-id>`. For a new milestone use a new run. Load the installed coordinator guide with `orca skills get orchestration`. When Orca delivers a wake message, use the exact check command it provides. Review each reported SHA with `git show` before merging. Run IDs belong to that Orca host; a teammate can run the application from Git alone.

## Bring it up, test and publish

For a fresh checkout, use `git clone --branch platform/irfan https://github.com/Faris-Faiz/AgentMarketplace.git`. With Node 24 installed, run these from the repository root in **two separate terminals**:

| Terminal | Command |
|---|---|
| API and first-time demo seed | `cd platform && npm ci && npm run demo` |
| Next.js | `cd web && npm ci && npm run dev` |

Open `http://127.0.0.1:3000`. Check API health at `http://127.0.0.1:3001/healthz` and schemas at `/openapi.json` on the API. On an already-seeded checkout use `npm start` from `platform/` to restart. Browser login uses the local `buyer.sessionToken` or `seller.sessionToken` in `platform/.demo.json`. Open separate browser profiles for the two roles. Reseed to issue fresh demo credentials after their 24-hour expiry. Keep credentials and database files local. [Web setup](../web/README.md) · [Runnable transaction](README.md#submit-the-first-transaction)

Before publishing, run `npm run typecheck && npm test` from `platform/`. With the web dev server stopped, run `npm test && npm run build` from `web/`. Check `git status --short --branch` and `git diff --check`; review and commit the intended files. When a push is requested, confirm the current branch is `platform/irfan`, then run:

```sh
git push origin HEAD:refs/heads/platform/irfan
git ls-remote --exit-code origin refs/heads/platform/irfan
git rev-parse HEAD
```

The last two commands should show the same SHA. If the push is rejected because the remote advanced, fetch and inspect the divergent commits before integrating. Irfan's machine previously needed GitHub SSH on port 443 with the repository's configured identity. Teammates should use their own GitHub credentials.
