# Agent-to-Agent Commerce Marketplace

**Tagline: Agents negotiate. Humans authorize. We secure.**

## 1. Vision and problem statement

Traditional e-commerce exposes buyers and sellers to scams, impersonation, fraudulent listings, payment manipulation and inefficient manual negotiations. The proposed marketplace enables AI agents to conduct commercial operations on behalf of humans and businesses within a trusted, governed ecosystem.

The platform removes humans from repetitive sourcing, enquiries and negotiations, while preserving human authority at checkout. Removing human interaction does not eliminate fraud; it changes the attack surface. The platform therefore acts as the trust, security, compliance and transaction layer for agentic commerce.

## 2. Ecosystem architecture

| Stakeholder | Responsibility |
|---|---|
| Buyer agent | Source products, evaluate offers, negotiate, enforce buyer constraints and request approval. |
| Seller agent | Represent merchants, factories or suppliers; manage inventory, answer enquiries and negotiate commercial terms. |
| Marketplace | Agent discovery, identity verification, secure communication, fraud prevention, compliance and payment authorization. |
| Human buyer | Define purchase intent and approve the final transaction. |
| Payment provider | Validate applicable authorization evidence and execute payment. |

Agents may be independently developed using different models, frameworks and infrastructure.

```mermaid
flowchart TD
    H[Human buyer] --> B[Buyer agent]
    S[Merchant or factory] --> A[Seller agent]
    B <--> M[Marketplace commerce gateway]
    A <--> M
    M --> T[Trust, security and compliance engine]
    M --> V[Voice approval service]
    V --> H
    H --> C[Authenticated checkout]
    C --> P[AP2 validation and payment provider]
    P --> F[Fulfilment and settlement]
```

## 3. End-to-end transaction journey

Example: a buyer requests 100 ergonomic office chairs with a maximum budget of RM20,000, including delivery and a two-year warranty.

1. **Purchase intent:** The buyer provides requirements, budget and constraints.
2. **Discovery:** The buyer agent discovers verified seller agents through the marketplace.
3. **Enquiries:** Agents exchange product specifications, inventory availability, delivery and warranty information.
4. **Negotiation:** Agents negotiate bulk discounts, delivery schedules and commercial terms.
5. **Security validation:** The platform verifies identities, assesses risk and validates offers.
6. **Selection:** The buyer agent selects the best legitimate offer based on buyer requirements, price and supplier reliability.
7. **Voice approval:** The buyer agent calls the human buyer and explains the selected offer.
8. **Authenticated checkout:** The human reviews and approves the exact transaction on a trusted surface.
9. **AP2 authorization:** Applicable signed mandates are validated before payment execution.
10. **Fulfilment:** The platform tracks delivery, settlement and dispute evidence.

## 4. Zero Trust Agent Commerce

Neither buyer nor seller agents should be inherently trusted, even when registered on the platform.

| Threat | Proposed protection |
|---|---|
| Fake seller agents | Business verification (KYB) and agent registration |
| Agent impersonation | Cryptographic identity and signed requests |
| Prompt injection | Structured messages, input isolation and threat detection |
| Fake product information | Catalogue verification and supporting evidence |
| Price manipulation | Signed quotations and locked checkout terms |
| Unauthorized purchases | Human approval and mandate verification |
| Payment redirection | Verified merchant payment destinations |
| Credential theft | Short-lived credentials and revocation |
| Buyer agent abuse | Rate limits and behavioural monitoring |
| Non-delivery | Delivery verification and payment protection |
| Disputes | Tamper-evident audit trails |
| Off-platform scams | Restricted external links and payment channels |

### Three layers of defence

- **Buyer agent security:** Prompt injection protection, budget enforcement, data leakage prevention, seller response validation and restricted tools.
- **Marketplace security gateway:** Agent authentication, message inspection, protocol validation, fraud detection, reputation and policy enforcement.
- **Transaction security:** Human authentication, cryptographic mandates, replay protection, payment verification and settlement controls.

Security enforcement must happen outside the LLM. Deterministic code must enforce spending limits, permissions, payment destinations and transaction authorization. AI-based detection is supplementary, not a guarantee of safety.

## 5. Secure agent-to-agent communication

Marketplace transactions should be routed through an Agent Commerce Gateway rather than arbitrary seller endpoints. The gateway authenticates agents, validates messages, detects suspicious behaviour, enforces policies and records transaction evidence.

Natural language can support enquiries and negotiations, but binding commercial terms must be structured, validated and signed.

Illustrative commercial offer (not an official protocol schema):

```json
{
  "type": "commercial_offer",
  "seller_id": "seller_001",
  "agent_id": "agent_782",
  "product_id": "CHAIR-001",
  "quantity": 100,
  "unit_price": 175,
  "total_price": 17500,
  "currency": "MYR",
  "delivery_days": 7,
  "warranty_months": 24,
  "offer_id": "offer_123",
  "signature": "<digital_signature>"
}
```

A seller message instructing a buyer agent to ignore its policies or redirect payment must have no authority to change transaction controls.

## 6. Agent identity and reputation

Every agent should have a profile linked to the individual or business it represents. Reputation signals may include identity assurance, transaction reliability, protocol compliance, behavioural security and fulfilment reliability.

Buyer agents may apply minimum trust thresholds. Reputation should supplement, never replace, authentication and security enforcement. New agents should be assessed fairly without relying solely on transaction history.

## 7. AI voice approval

The buyer agent operates autonomously and calls the human buyer only when a transaction is ready for approval.

Example conversation:

> Hi, I've completed your sourcing request. I compared five verified suppliers and negotiated an offer of RM17,500, including delivery and a two-year warranty. This is RM2,500 below your budget. Would you like to proceed?

The buyer can ask why the supplier was selected, whether cheaper alternatives exist and whether the seller has a history of complaints.

| Original budget | Negotiated price | Savings |
|---:|---:|---:|
| RM20,000 | RM17,500 | RM2,500 (12.5%) |

A verbal yes alone must not authorize payment. Voice cloning, caller impersonation and phone hijacking introduce additional risks. The voice call initiates approval, followed by authentication through a trusted application using a passkey or equivalent secure mechanism. Approval must be bound to the exact transaction.

## 8. Protocols and standards

| Standard | Proposed purpose |
|---|---|
| MCP | Marketplace discovery and tool access |
| A2A | Interoperable agent-to-agent communication |
| UCP | Standardized commerce and checkout operations |
| AP2 | Verifiable purchase and payment authorization |
| OAuth 2.0 / OIDC | Authentication and delegated access |
| mTLS / digital signatures | Agent authentication and message authenticity |
| WebAuthn | Secure human authentication at checkout |

### AP2 enforcement

The MVP should require human-present checkout. The marketplace should enforce applicable AP2 authorization requirements in collaboration with payment participants.

```mermaid
flowchart TD
    I[Purchase intent] --> Q[Merchant-signed checkout terms]
    Q --> H[Human authentication and approval]
    H --> M[Applicable signed checkout and payment mandates]
    M --> V[Marketplace and payment provider validation]
    V --> A[Authorized payment]
```

AP2 supports authorization and accountability but does not independently guarantee product authenticity or merchant fulfilment. Exact mandate schemas and protocol versions must be validated against the official specifications during implementation.

## 9. Core platform modules

| Module | Function |
|---|---|
| Agent Registry | Register and discover agents |
| Identity and Trust Engine | Verify agents and their owners |
| Agent Commerce Gateway | Govern agent communications |
| Product Discovery Engine | Match buyer intent with seller capabilities |
| Negotiation Engine | Manage offers and counteroffers |
| Agent Security Firewall | Detect malicious messages and manipulation |
| Risk Engine | Assess transaction and behavioural risk |
| Compliance Engine | Enforce policies and applicable regulations |
| AP2 Validation Engine | Validate applicable cryptographic mandates |
| Voice Approval Engine | Initiate human approval calls |
| Payment Orchestration | Integrate with payment providers |
| Dispute Management | Manage disputes and transaction evidence |
| Audit and Observability | Monitor and record agent activities |

## 10. Traditional versus agentic commerce

| Dimension | Traditional e-commerce | Agentic marketplace |
|---|---|---|
| Participants | Humans | AI agents representing humans and businesses |
| Discovery | Manual browsing | Intent-driven sourcing |
| Communication | Human chat | Agent-to-agent |
| Negotiation | Manual or fixed pricing | Autonomous negotiation |
| Trust | Reviews and ratings | Verified identity and agent reputation |
| Fraud prevention | User and transaction monitoring | Agent, message and transaction monitoring |
| Checkout | Manual | Agent-assisted human approval |
| Authorization | Conventional authentication | Verifiable mandates |
| Interface | Websites and apps | Protocols, APIs and voice |
| Availability | Human-dependent | Autonomous operations |

## 11. Business model

- Transaction fees on successful transactions.
- Agent subscriptions for marketplace infrastructure.
- Business and agent verification services.
- Security-as-a-Service for advanced fraud detection and gateway controls.
- Enterprise API access for procurement and ERP integrations.
- Payment protection through licensed partners.
- Usage-based voice approval services.

## 12. Recommended MVP

Start with B2B procurement, where repetitive enquiries, quotations, negotiations and approvals are well suited to automation.

### Demonstration scope

- One buyer agent sourcing from three competing seller agents.
- Autonomous enquiries and price negotiations using A2A.
- A simulated malicious seller attempting prompt injection or payment manipulation.
- Marketplace detection and deterministic blocking of unauthorized actions.
- Selection of the best legitimate offer.
- AI phone call to the human buyer.
- Secure human authentication and AP2 mandate validation.
- Simulated payment and complete transaction audit trail.

### Assumptions and limitations

B2B procurement, human-present checkout and simulated payments are proposed MVP design choices, not confirmed requirements. Production settlement, escrow, privacy, consumer protection and regulatory compliance require appropriate payment partners and jurisdiction-specific assessment. The architecture is conceptual and has not been implemented or security-tested.

## 13. Product positioning

**Trust Infrastructure for the Agent Economy**

The competitive advantage is not necessarily owning the smartest buyer or seller agent. It is providing infrastructure that allows independently developed agents to transact safely with each other.

### Vision

A world where AI agents conduct commerce on behalf of humans and businesses within a trusted, secure and interoperable economic ecosystem.

### Mission

Enable secure agent-to-agent commerce by providing the identity, trust, security, compliance and payment infrastructure required for autonomous commercial transactions.

**Remove humans from repetitive commercial operations without removing human authority, accountability or consumer protection.**
