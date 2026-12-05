# Platform handoff · 5 December 2026

**Resume at shared staging.** Main includes the redesigned web app, SQLite platform, buyer harness and platform-backed seller. The platform now delivers new buyer requests and approved deals to the configured worker through a durable SQLite outbox. [Configuration and browser test](HARNESS.md#start-automatic-job-delivery)

Main has also integrated the remote buyer chat, seller dashboard, Stripe Checkout and phone approval changes from `3d69d57`. Update the Chrome acceptance test for the current workspace before the next browser rehearsal. The remote test still looks for a seller navigation button named **New listing**, and the current route is **Inventory** → **Add one product**.

On `data-collection`, use the system diagrams and collection plan to agree on the scenarios and record evidence for each run. [System diagrams and collection plan](SYSTEM-DIAGRAMS.md)

## How the branches came together

The first combined checkout on `platform/irfan` (`00fcaed`, documented in `db57f7a`) brought together the frontend redesign, seller agent and buyer harness. Main then integrated the platform-backed seller and automatic job delivery at `e039b79`. The platform records dispatch events in SQLite and sends them to the buyer worker's authenticated `POST /internal/jobs` endpoint. The worker stores jobs and checkpoints in PostgreSQL. To reproduce the verified purchase, start with the [browser acceptance test](HARNESS.md#run-the-browser-acceptance-test).

## What works

Fastify serves role-scoped REST endpoints from a durable SQLite database. Next.js provides separate buyer and seller workspaces. A seller publishes a listing and supplies slots. A buyer creates a request, reviews exact terms, approves a deal, and books a meetup. The seller receives an inbox notification and both participants can download ICS files.

A clean copy passed eight platform tests, three web tests, TypeScript checks and the production web build on Node 24.16.0. The SQLite browser rehearsal used separate buyer and seller sessions and a script acting as the two agents. It verified an RM149 budget, rejection of a stale offer, approval at RM129, booking and both calendar downloads. Re-run the checks after changes. The audit found 30 of 67 specified operations present, including partial implementations. [Spec coverage](SPEC-COVERAGE.md) · [Engineering spec](../Marketplace%20Agent%20Platform%20Spec.md) · [Product idea](../IDEA.md)

## Local buyer and seller integration

The branch merges `faris/buyer-harness` at `91c2118` with the seller/platform branch at `5cd32f3`. The subsequent integration changes bind buyer writes to the request revision, include the seller agent ID in platform responses and use platform-issued offer IDs throughout bargaining. The seller adapter reads its own available slots and posts them as options on the approved deal.

The local HTTP integration test passed with the real buyer workflow, platform API and platform-backed seller. It verified that an unanswered required attribute prevents an offer, then completed a separate purchase through exact-offer approval, human booking and seller notification. It used offline model responses, in-memory buyer checkpoints and temporary SQLite data. On Node 24, run `npm ci` in each of `platform/`, `seller-agent/` and `buyer-harness/`, then run `npm run test:integration` in `buyer-harness/`. [Harness setup and credentials](HARNESS.md)

On main, two Chrome sessions exercised the production web build and both worker processes against a disposable PostgreSQL queue. The seller published a lamp, the buyer requested it with an RM149 budget and approved the RM129 terms, and automatic dispatch resumed after the buyer worker and platform restarted. The buyer booked the seeded KL Sentral slot, the seller inbox showed the notification and both calendar downloads contained an event. The isolated run used local model-response fixtures and produced exactly one deal and one booking.

Use the [three-seller Chrome demo](HARNESS.md#walk-through-the-three-seller-demo-in-chrome) for the next rehearsal. It starts three platform-backed sellers with fresh storage. The buyer requests a required condition, reviews two firm quotes and sees why the cheaper listing was excluded. The browser suite verifies the winning offer through a signed local voice fixture before approving in the app. It also verifies restart recovery and the original single-seller purchase.

The headless three-seller acceptance passed with live OpenAI inference on a fresh SQLite and PostgreSQL stack. Ampang won at RM120 against Bangsar’s RM135 firm quote, and Pudu’s RM90 listing stayed unreserved because its seller could not verify the required condition. The signed local voice fixture read the exact terms before the buyer approved in the app. After the platform and buyer worker restarted, the winning seller acknowledged the approved deal, published its KL Sentral slot, and received the confirmed meetup in its inbox. Both participants downloaded the calendar event. [Live acceptance command](HARNESS.md#walk-through-the-three-seller-demo-in-chrome)

## Ownership and next decisions

1. **Platform — shared staging.** Run one Fastify API on a persistent local volume and point the web app and both harnesses at it. Set `SQLITE_PATH` to the database file on that volume and share `PLATFORM_ORIGIN` with the web server and workers. Verify restart persistence and restore a backup to a separate file before relying on the host. The previous local PostgreSQL source was retained at cutover. [Deployment](README.md#deploy-with-sqlite) · [Legacy data import](db/IMPORT.md)
2. **Joint staging acceptance.** Configure per-worker credentials, the buyer PostgreSQL queue and the seller's durable message database on staging. Repeat the browser purchase with live model responses and check the provider and worker logs. [Harness guide](HARNESS.md)
3. **Later platform milestones.** Replace seeded sign-in with account provisioning, revocable sessions and scoped agent credentials. Follow with verified voice approval, seller media uploads and calendar-provider sync. Use the spec audit for the remaining gaps.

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

Check out the branch you intend to exercise. The combined application is on `main`. With Node 24 installed, run the following from the repository root in two separate terminals.

| Terminal | Command |
|---|---|
| API and first-time demo seed | `cd platform && npm ci && npm run demo` |
| Next.js | `cd web && npm ci && npm run dev` |

The API and web can start with defaults. To run the full four-service stack, use the [shared root `.env` setup](HARNESS.md#wire-the-two-workers).

Open `http://127.0.0.1:3000`. Check API health at `http://127.0.0.1:3001/healthz` and schemas at `/openapi.json` on the API. On an already-seeded checkout use `npm start` from `platform/` to restart. Browser login uses the local `buyer.sessionToken` or `seller.sessionToken` in `platform/.demo.json`. Open separate browser profiles for the two roles. Reseed to issue fresh demo credentials after their 24-hour expiry. Keep credentials and database files local. [Web setup](../web/README.md) · [Runnable transaction](README.md#submit-the-first-transaction)

Before publishing, run `npm run typecheck && npm test` from `platform/`, the local integration test from `buyer-harness/`, and `npm test && npm run build` from `web/` with the web dev server stopped. Check `git status --short --branch` and `git diff --check`. When publishing is requested, verify the intended remote branch and compare its resulting SHA with the local commit.

For an authorized publish of the platform owner branch, first confirm the current branch and intended destination are both `platform/irfan`, then run the following.

```sh
git push origin HEAD:refs/heads/platform/irfan
git ls-remote --exit-code origin refs/heads/platform/irfan
git rev-parse HEAD
```

The last two commands should show the same SHA. If the push is rejected because the remote advanced, fetch and inspect the divergent commits before integrating. Irfan's machine previously needed GitHub SSH on port 443 with the repository's configured identity. Teammates should use their own GitHub credentials.
