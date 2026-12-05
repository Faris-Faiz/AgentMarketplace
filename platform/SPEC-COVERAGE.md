# Platform coverage against the hackathon spec

This audit records the pre-integration baseline below. Main now supports automatic buyer dispatch, platform-backed seller offers and browser booking. The local browser acceptance test exercises both harnesses, the seller inbox, calendar downloads and restart recovery with offline model responses. [Current handoff](HANDOFF.md) · [Run the test](HARNESS.md#run-the-browser-acceptance-test)

## Evidence and scope

Baseline reviewed on 5 December 2026 at `d58519e`. Comparing method and path in section 6 of the engineering spec with the API's generated OpenAPI document found **30 of 67 specified operations present**. The other 37 include the unimplemented Twilio media socket. This counts routes once per HTTP method and includes partial implementations. It excludes extra routes such as the dashboard snapshot. Passing a route check alone does not establish feature completion. [Engineering spec](../Marketplace%20Agent%20Platform%20Spec.md) · [Harness contract](HARNESS.md)

| Requirement | Current platform behavior | Work needed for the specified MVP |
|---|---|---|
| Identity and policy | Session-authenticated humans, scoped agent credentials, ownership checks, private buyer budget and seller floor. The demo seed provisions the accounts. | Registration, session issuance and revocation, phone verification, editable agent profiles and versioned owner policies. The data model scopes by account and participant; multi-user tenant delegation needs a defined model. |
| Listings and seller media | Sellers create, edit and publish structured drafts. Buyers see published listings. | Archive route, photo/video upload, validation, signed playback, Mux webhook deduplication, draft extraction and review of generated fields. |
| Requests and matching | Buyers create requests and get candidates filtered by text, price, location and attributes. | Edit/cancel request, richer progress and ranked match evidence. Agree on the new-request trigger with the buyer team. |
| Negotiation and approval | Participant-only offer history, revisions, seller firm offers, one item hold, buyer-session yes/no decisions, expiry and changed-term rejection. | Voice enrollment, challenge, verified call decision, call reconciliation and fallback after missed/ambiguous calls. The app decision already works while approval is pending. |
| Agent communication | Scoped REST operations give both harnesses authoritative terms and stable IDs. | Harness teams implement peer discovery, A2A messages and task recovery. Agree on how the seller receives the negotiation and approved deal IDs and where the platform dispatches meetup events. |
| Meetups and notifications | Seller-owned slots, seller-agent option proposals, buyer booking, cancellation, versioned notifications, seller inbox and participant-specific ICS downloads. | Slot editing/retirement, stored buyer scheduling preauthorization and delegated booking. |
| Calendars and background work | Booking and cancellation write calendar work in the same transaction with stable per-party event IDs. | Google OAuth, provider event creation/update/cancellation, leased retries and timeout reconciliation. An outbox record alone does not put an event in Google Calendar. |
| Analytics and promotion | Manual listing publication and negotiation are available. | Deduplicated engagement events, analytics, consented boost policy, cooldowns and caps. |

## Acceptance checks

- **Verified on the baseline:** private terms, matching within budget, one winner for competing holds or slots, one deal per approval, stale/expired decisions rejected, inbox notification and ICS download. The browser flow exercised the REST calls a harness would make. [Platform tests](test/) · [Web tests](../web/test/)
- **Partial:** exact-price consent is verified in the signed-in app. Phone verification and call outcomes need provider tests. Booking confirmation is verified locally; connected calendar creation and retry behavior need a provider integration.
- **Open:** media upload/processing/replay, automated listing drafts, and engagement-triggered promotion. A real two-harness run is a separate acceptance check owned jointly with the harness teams.

## Deployment decision

SQLite now backs the local platform. The migrated API exposes the same OpenAPI methods and paths as the baseline. The PostgreSQL import preserved both demo accounts, scoped credentials, agent and listing IDs, and the seller slot. Authenticated workspace, listing and inbox responses matched before and after cutover. The source had no prior deals or bookings.

Eight SQLite API tests passed, including interprocess contention for one hold, replay after process exit, disconnect rollback and competing bookings. In separate Chrome sessions against a rehearsal database, a seller published an item, a buyer requested it, a stale offer was rejected, and an RM129 approval led to a booking, a seller notification and two participant calendar downloads. The test used the REST contract for agent actions.

Deploy the API with a persistent writable local directory for its database and journal files. Both harnesses and the web app access it through Fastify. The local check covers a single host. Backups, recovery and storage durability on the chosen deployment host still need verification. [Deployment instructions](README.md#deploy-with-sqlite) · [Existing-data import](db/IMPORT.md)

For the next integrated demo, prioritize the buyer-request and deal handoffs with both harness teams. For shared deployment beyond seeded users, prioritize account/session provisioning. Voice, media and calendar-provider completion each need their own acceptance run.
