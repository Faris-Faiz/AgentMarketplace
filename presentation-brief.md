# Orbit Market · presentation brief

A five-minute hackathon pitch for judges and attendees. Allow three minutes for the six slides and two minutes for the product walkthrough. The closing invitation is to watch the purchase in the two workspaces.

## The purchase

A Kuala Lumpur seller has a copper reading lamp and knows their lowest acceptable price. A buyer has RM149 to spend. In a manual sale the buyer finds the listing, checks the price, agrees to the terms and arranges pickup. A listing helps someone discover the lamp and messages let them bargain. Someone still has to connect the latest offer to a decision and pass the agreed pickup back to both people. The manual sequence in the deck is an illustration of those tasks. The people are demo roles. [Product idea](IDEA.md) · [Browser scenario](integration/browser.test.mjs)

**Current interface.** Choose the buyer role to open Chat. A buyer describes one item in ordinary language, reviews the saved brief and selects **Start negotiating**. The agent conversation and offer revisions appear in the same thread. Confirming an edited brief restarts negotiations and cancels a pending offer. On the seller side, Dashboard shows sales and stock, Assistant previews CSV imports, Inventory manages products, Negotiations shows live conversations and Logistics tracks handovers. [Buyer chat](web/components/BuyerChat.tsx) · [Conversation view](web/components/AgentPod.tsx) · [Seller workspace](web/components/SellerWorkspace.tsx)

**Why delegate it?** Both people can state their limits once. The buyer agent finds matches, checks required attributes and exchanges recorded offers with the seller agent. The seller keeps its price floor private. The platform binds a firm offer's terms, revision and expiry to a buyer approval. An approved deal opens seller-supplied pickup options. Booking puts a notice in the seller inbox and makes an ICS file available to each participant. [Buyer workflow](buyer-harness/src/workflow.ts) · [Seller policy](seller-agent/platform.ts) · [Approval](platform/src/transactions.ts) · [Meetups](platform/src/meetups.ts)

**Proof from the earlier interface.** The documented local two-browser acceptance run published this lamp at RM129 with a private RM115 minimum. The buyer requested it with a maximum of RM149 and approved RM129. The buyer worker was offline at approval. After a failed delivery, the platform and buyer worker restarted, the buyer chose KL Sentral main concourse, and the seller saw the confirmation. The test checked one deal, one booking and an event in both calendar downloads. The model responses were scripted. RM149 and RM129 measure different things. The pitch makes no discount or time-savings claim. [Test](integration/browser.test.mjs) · [Verified handoff](platform/HANDOFF.md)

**Recovery and next milestone.** SQLite records the deal and the pending job together. Delivery retries and the buyer's PostgreSQL job queue deduplicates repeated work. The next joint milestone is to repeat the purchase on shared staging with live model responses. The lamp rehearsal used in-app approval and calendar downloads. Current main also implements optional Twilio approval using an in-app code and optional Stripe Checkout before booking. These provider flows have separate tests. [Phone tests](platform/test/voice.test.ts) · [Payment tests](platform/test/payments.test.ts) [Dispatch](platform/src/dispatch.ts) · [Integration guide](platform/HARNESS.md) · [Handoff](platform/HANDOFF.md)

## Visual and motion direction

| Element | Source and treatment |
| --- | --- |
| Palette | Light product theme. Ink #142e48, primary blue #194e98, secondary ice #dbeefa, accent #e76627, paper #f6f9fb, white surface, muted text #506478, rules #bdceda. The app uses ice with #163e6b for status, including confirmations. Orange marks attention, deep rust #b74710 gives it a legible text counterpart, and errors use #862b1b on #fff0e9. A full blue field expands the real workspace hero for the reveal. |
| Type | The bundled Barlow Semi Condensed Bold sets the wordmark and headlines. DM Sans variable sets copy, controls and data labels. The app uses 16px body text, 2rem section headings, .94–1.02 heading line height and roughly −.045em title tracking. Scale up the same relationships for projection. |
| Forms and surfaces | White cards with thin rules, 5px input/button corners, 7px cards, 10px hero panels. Solid blue primary actions, outlined secondary actions, ice status labels. The chat adds blue user bubbles with 16px corners and a 4px trailing corner. Flat surfaces use borders and alignment for hierarchy. No app-wide glass or shadow treatment. |
| Assets | Copy the app's actual two-pseudo-element brand mark and wordmark styling. Use its two-hand lamp print and both local font files. The app uses text navigation glyphs. The separate space-crew illustration and promo keyboard belong to other views. |
| Motion | The workspace has no global animation library. The promo uses GSAP with power3.out and power4.out and short staggered reveals. Extend that vocabulary with reversible builds and slower shared-object travel. The drifting registration grid, paper arrangement, budget and offer slips, diagram and recovery counters are presentation treatments inferred from the lamp print. |
| Evidence on screen | Use real field labels, prices, condition, item and venue. Chat, approval and inbox excerpts are enlarged reconstructions. The lamp message illustrates what the presenter can type. The manual task cards are illustrative prompts, not interviews or transcripts. |

[App styles](web/app/globals.css) · [Brand and artwork](web/components/Workspace.tsx) · [Buyer workspace](web/components/BuyerWorkspace.tsx) · [Seller workspace](web/components/SellerWorkspace.tsx) · [Promo animation](agent-marketplace-promo/compositions/negotiate.html)

## Six-slide running order

| Time | Beat | Picture and presenter action |
| --- | --- | --- |
| 0:00–0:15 | One lamp, before the deal | The original lamp handoff fills half the frame. Introduce the buyer and their RM149 limit. |
| 0:15–0:45 | The manual purchase | Follow the same lamp into the listing. Build the trail from price to pickup. Walk through what the two people have to settle. |
| 0:45–1:10 | The approval gap | Isolate the budget and the offer. Explain how an amount below the ceiling still needs a decision on exact terms. |
| 1:10–1:40 | The turn | Show the buyer chat brief and Start negotiating. Trace the proposal and firm RM129 offer across to the seller’s Negotiations view. |
| 1:40–2:05 | The handoff | Show the price and payment condition in the approval card. Approve, choose the slot and reveal the seller confirmation. The manual questions now have a shared answer. |
| 2:05–3:00 | Proof and invitation | Explain the offline worker, persisted dispatch and restart. Reveal the verified counts, name shared staging as the next test, then invite the judges into the walkthrough. |
| 3:00–5:00 | Product walkthrough | Start with a published lamp, an available KL Sentral slot and separate signed-in buyer and seller sessions. In buyer Chat, describe the lamp and RM149 limit, confirm the brief, then open its negotiation trail. Switch to seller Negotiations for the other side. Return to buyer Chat for approval and booking, then show seller Inbox and the calendar link. The closing link opens the local app on port 3000. Prepare the workers, the chat model and the fresh listing/slot in advance using the shared root environment. The historical payment-at-pickup path uses checkout disabled. [Harness setup](platform/HARNESS.md) |

No external research figures, customer quotes or verification placeholders are needed.
