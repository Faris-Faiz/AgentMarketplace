# Orbit Market · A second-hand GPU

Seven scenes for hackathon judges. Allow roughly three minutes of speaking over the deck and two minutes in the actual application at the fifth scene. The presentation uses the requested Orbit Market pitch name. The current checkout labels the app Agentic Marketplace.

## The transaction

A local buyer in Kuala Lumpur asks for a used graphics card with a maximum spend. The selected scenario uses the used MSI RTX 3060 Ventus 2X 12GB from the PC-parts catalog. The catalog lists RM1,099 and a private seller minimum of RM950. The RM1,100 ceiling is the buyer brief for this rehearsal. The negotiated price and recovery totals on the evidence slide must come from the GPU run. The catalog is demo inventory, and these prices describe that scenario. [Catalog](platform/db/pc-parts-data.ts)

A buyer can already delegate parts of the shopping trip. Amazon’s Alexa for Shopping helps users compare products and build a cart. Visa Intelligent Commerce and Mastercard Agent Pay support delegated payment subject to buyer authorization. Sellers have begun delegating, too. Google’s Business Agent answers product questions on behalf of participating retailers. [Amazon Alexa for Shopping](https://www.aboutamazon.com/news/retail/alexa-for-shopping-ai-assistant) · [Visa Intelligent Commerce](https://developer.visa.com/docs/visa-intelligent-commerce) · [Mastercard Agent Pay](https://www.mastercard.com/global/en/news-and-trends/press/2025/april/mastercard-unveils-agent-pay-pioneering-agentic-payments-technology-to-power-commerce-in-the-age-of-ai.html) · [Google Business Agent](https://blog.google/products/ads-commerce/agentic-commerce-ai-tools-protocol-retailers-platforms/)

Orbit’s prediction concerns the moment before checkout for a negotiable item. A used GPU listing can state the memory and asking price. Learning what the seller will actually accept and when they can meet takes a conversation. A buyer can delegate those questions across listings. A seller who supplies a private floor and available pickup times gives their agent enough authority to make a firm offer while the owner is busy. Slide 2 maps a fixed-price purchase and a local resale purchase side by side. Slide 3 connects the buyer and seller incentives to delegate. Slide 4 shows the GPU offer their agents produce. The named companies are independent examples of market direction.

### The security question on slide 2

A buyer expects to discuss condition, price and pickup in a resale chat. A scammer can use the same conversation to request an off-platform deposit, direct someone to a fake checkout page, or change the payment destination. Sellers can also be targeted by a supposed buyer sending a fake payment confirmation. These are illustrative risks. The GPU proof on slide 6 measures recovery after a restart. [Singapore Police fake-buyer phishing advisory](https://www.police.gov.sg/media-hub/news/2026/10/20261023_police_advisory_on_phishing_scams_involving_fake_buyers_on_online_marketplace) · [ScamShield e-commerce situation report](https://www.scamshield.gov.sg/resources/essr/1h-2026/)

Orbit screens listing and negotiation text and can close an unsafe negotiation when a seller asks for payment outside the platform. The buyer still has to approve a recorded offer. The staged Quick Flip Trading seller demonstrates an off-platform deposit request arriving during a negotiation. The phishing and payee-switch examples explain what participants may encounter and carry no claim of universal detection. [Screening rules](buyer-harness/src/trust.ts) · [Negotiation workflow](buyer-harness/src/workflow.ts) · [Demo sellers](platform/README.md#demo-marketplace-with-malicious-sellers)

### How Orbit handles the purchase

A buyer can describe the item in chat, review the shopping plan, and select **Start shopping**. Each item produces a buyer request. The buyer worker screens candidates and seller messages, selects matching listings, asks about requirements and exchanges proposals with a seller agent. The seller agent works within the asking price and seller’s private floor. The platform records the resulting firm offer and its revision. A pending approval refers to that exact offer. The buyer reviews the item, price and conditions before making the decision. [Chat](web/components/BuyerChat.tsx) · [Buyer workflow](buyer-harness/src/workflow.ts) · [Seller adapter](seller-agent/platform.ts) · [Approval](platform/src/transactions.ts)

Once the buyer approves, the platform creates a deal and writes a pending deal.approved dispatch entry in the same SQLite transaction. Delivery retries when the worker is unavailable. The PostgreSQL worker uses a stable job identifier and persists completed steps. A write retried with the same idempotency key can replay its result. The meetup transaction enforces booking constraints and writes the seller’s meetup.confirmed notification and calendar work. Each participant can download a calendar.ics containing a VEVENT. Exactly one deal and one booking is a checked outcome of the rehearsal, rather than an unrestricted claim about every failure mode. [Dispatch](platform/src/dispatch.ts) · [Worker store](buyer-harness/src/store.ts) · [Meetups](platform/src/meetups.ts) · [Database migrations](platform/migrations)

## Visual and motion direction

| Element | Design evidence and pitch treatment |
|---|---|
| Palette | Use app ink #142e48, primary blue #194e98, ice #dbeefa, paper #f6f9fb, orange #e76627, muted #506478, rule #bdceda, and white cards. A dark or blue stage can mark a dramatic shift. A brighter tint on dark supports projection. |
| Type | Embed the app’s Barlow Semi Condensed 700 for headlines and DM Sans variable for controls and body. Preserve the app’s close headline tracking and roughly single-line-height setting. Scale the hierarchy for a 1920 × 1080 stage. |
| Forms | Flat bordered surfaces, small-radius controls and asymmetric chat bubbles come from the product. Restore the real CSS brand mark and wordmark treatment. The app draws the mark with two pseudo-elements and uses small inline symbols. |
| Art | The product’s existing illustration depicts another item. This pitch commissions a new illustrated dual-fan GPU product plate, an interpretive depiction of the item rather than a listing photo. The thin orbital curves and print treatment extend the brand mark into the stage. |
| Motion | Borrow eased exchanges and staggered entrances from the promo. Use GSAP and Flip to carry shapes across cuts. The offer must remain visibly undecided. Confer agency through a pause, then wait for the actual buyer in the live app. |

[Product CSS](web/app/globals.css) · [Chat CSS](web/components/BuyerChat.module.css) · [Product navigation](web/components/Workspace.tsx) · [Promo storyboard](agent-marketplace-promo/STORYBOARD.md) · [Original product goals](IDEA.md) · [Engineering spec](<Marketplace Agent Platform Spec.md>)

## Slide plan

| Slide | Story | Motion and presenter action |
|---|---|---|
| 1 | A shopping list and a budget | Establish Orbit Market, the used GPU and the buyer limit. Type the item and resolve the budget chip. |
| 2 | How a listing becomes a deal | Follow the same graphics card through a fixed-price online store and a local resale listing. In resale chat, the buyer checks condition and agrees on price and pickup. At that same point, identify three warning signs: an off-platform deposit request, a phishing link posing as checkout, and instructions to pay a different account. |
| 3 | When buyers send agents, who answers? | Trace discovery and authorized payment around the agreement that a local sale still needs. Introduce the seller’s reason to delegate, then carry the two roles into the negotiation on slide 4. |
| 4 | Two agents bring one offer back | Carry the threads into the buyer and seller positions. Exchange offers and leave the exact approval card highlighted for the human. |
| 5 | Live walkthrough | Draw the route through request, match, negotiation, approval, booking, notification and calendar download. Switch to the actual app here and return after booking. |
| 6 | What survived the restart | Separate the price from the budget, show service interruption and recovery, count database outcomes and show both calendars. Make the local scripted-response context visible. |
| 7 | The buyer keeps the final say | Return to the original shopping list, resolve the promise and settle the Orbit Market wordmark last. |

The deck’s hash, notes and navigation support a live presenter. The companion video is a standalone cut of the animated deck. The walkthrough belongs in the running application.

## Presenting the purchase live

Before presenting, use a demo seller whose published inventory includes the used RTX 3060 and whose available slots include KL Sentral. The separate PC-parts seeder populates the catalog for that seller. Confirm the buyer worker can reach that seller peer. Use separate signed-in buyer and seller browser sessions. For the meetup route in this pitch, use the buyer’s pickup configuration. A saved delivery address may select delivery instead. [PC-parts seed](platform/db/seed-pc-parts.ts) · [Worker setup](platform/HARNESS.md) · [Delivery selection](platform/src/delivery.ts)

At the handoff, open a buyer chat and request the used RTX 3060 with an RM1,100 ceiling. Review the plan, select **Start shopping**, open the negotiation, read the actual firm terms, and make the approval decision. Select the offered KL Sentral slot. In the seller session, open the notification, then show that both participants can download their calendar event. A live-model run may negotiate a different price. The proof slide describes the specific scripted run recorded below.

## Rehearsal evidence

At commit `71b8ff9`, two signed-in Chrome sessions exercised a production build of the web app with the real Fastify platform, buyer worker, seller worker, temporary SQLite database and local PostgreSQL queue. For isolation, the web planner’s model endpoint was redirected to a loopback service. Planner, trust and negotiation responses were scripted. The seller published the catalog fixture through its authenticated browser API. The buyer entered the request in the actual chat, started shopping, approved the offer, and chose the pickup slot through the UI.

| Observed | GPU browser run |
|---|---|
| Offer exchange | RM980 proposed → RM1,080 countered → RM1,000 proposed → RM1,050 firm |
| Buyer decision | RM1,100 ceiling and RM1,050 approved. RM50 unspent in the budget. |
| Interruption | The buyer worker stopped before approval. Platform delivery failed at least once. Both services restarted against the same durable stores. |
| Recovery and fulfillment | One deal row and one meetup row, with no remaining dispatch entry. Pickup at KL Sentral main concourse. The seller opened a meetup confirmation. Both buyer and seller downloaded a calendar file with an event. |

The same assertions passed in a second isolated browser run. Captures from the current web app are available as presenter backup. [Actual buyer approval](presentation-screenshots/gpu-rehearsal/buyer-approval.png) · [Actual seller confirmation](presentation-screenshots/gpu-rehearsal/seller-confirmation.png)

## What the agents and payment service speak

The buyer and seller communicate using A2A v0.3 JSON-RPC. The buyer sends a structured offer reference with message/send. The platform-backed seller can return a result or a task the buyer polls. The GPU rehearsal exercised this exchange. [Buyer transport](buyer-harness/src/transport.ts) · [Seller A2A endpoint](seller-agent/platform.ts)

The payment implementation in this checkout creates Stripe Checkout Sessions and can use a PaymentIntent for a signed-in buyer paying an approved deal with a saved card. The GPU rehearsal used the pickup flow and made no card charge. Stripe calls its agent-facing checkout standard the Agentic Commerce Protocol (ACP). Google's Agent Payments Protocol (AP2) appears in the project's concept document. Neither protocol's implementation has been verified on this commit. [Payment implementation](platform/src/payments.ts) · [Stripe’s ACP description](https://stripe.com/blog/agentic-commerce-suite) · [Google’s AP2 description](https://cloud.google.com/blog/products/ai-machine-learning/announcing-agents-to-payments-ap2-protocol)

Separate tests for hosted checkout and saved-card payments passed with mocked Stripe responses. They check approved-deal payment handling independently of the GPU pickup proof. [Hosted checkout test](platform/test/payments.test.ts) · [Saved-card test](platform/test/wallet.test.ts)

## Presentation checks

Headless Chrome opened the HTML over a local file URL with networking disabled. Six forward presses reached slide 7. Early advances during motion immediately entered the next scene. All seven slides reached their final state after seven seconds without input. The resale security callout completed its entrance in 3.66 seconds. Back navigation showed the completed scene. Replay, notes, overview selection, direct jumps, hash reload, fullscreen, clicker keys and reduced motion were checked. No page or console errors were observed. The fixed stage was also checked at laptop, 4:3 projector and wide mobile dimensions for text extending beyond the scene.

The screenshots include every final state and mid-transition frames. The return to the shopping list uses a morph from the purchase record into the opening card’s design. The last slide displays its wordmark under the closing line.
