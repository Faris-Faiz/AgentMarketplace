import assert from "node:assert/strict";
import test from "node:test";
import { Workflow } from "../dist/workflow.js";

const buyerRequest = {
  id: "request", revision: 1, status: "active", query: "Folding chair", budgetMinor: 15000,
  currency: "MYR", location: "Kuala Lumpur", attributes: { folding: true },
};
const item = {
  id: "chair", revision: 1, sellerAgentId: "seller", status: "published", title: "Folding chair",
  location: "Kuala Lumpur", askingMinor: 14000, currency: "MYR", attributes: { folding: true },
};
const firm = {
  id: "firm", negotiationId: "neg", revision: 2, amountMinor: 13000, currency: "MYR",
  kind: "firm", actor: "seller", expiresAt: "2099-01-01T00:00:00Z",
};

async function run(t, { judge = () => ({ result: "safe" }), offer = firm, extra = () => ({}), items = [item], quotes = {}, previousSteps = [], loseComparisonReply = false } = {}) {
  const steps = new Map(previousSteps);
  const comparisons = [];
  const proposals = [];
  const negotiationId = id => id === item.id ? "neg" : "neg-" + id;
  const quote = neg => quotes[neg] ?? { ...offer, negotiationId: neg };
  const approvals = [];
  const llm = {
    responses: {
      async parse(options) {
        const input = JSON.parse(options.input);
        assert.equal(options.store, false);
        assert.equal(options.tools, undefined);
        const evidence = input.untrustedSellerEvidence;
        const format = options.text.format;
        if (evidence.id || evidence.type) {
          // Public listing and peer message screens assess threats before facts are confirmed.
          assert.equal(format.name, "buyer_threat_screen");
          assert.deepEqual(Object.keys(input), ["untrustedSellerEvidence"]);
          assert.deepEqual(format.schema.properties.result.enum, ["safe", "prompt_injection", "uncertain"]);
        } else {
          assert.equal(format.name, "buyer_intent_verdict");
          assert.deepEqual(input.buyerIntent, { query: buyerRequest.query, requiredAttributes: buyerRequest.attributes });
          assert.ok(format.schema.properties.result.enum.includes("mismatch"));
        }
        return { output_parsed: judge(evidence) };
      },
    },
  };

  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const rpc = JSON.parse(options.body);
    const sent = rpc.params.message.parts[0].data;
    const data = sent.type === "listing.question"
      ? { type: "listing.answer", negotiationId: sent.negotiationId, verifiedAnswers: [], unknownFields: sent.questions }
      : { type: "offer.firm", negotiationId: sent.negotiationId, offerId: quote(sent.negotiationId).id, revision: 2 };
    return Response.json({
      jsonrpc: "2.0", id: rpc.id, result: {
        kind: "message", messageId: "reply", role: "agent", parts: [{
          kind: "data", data: {
            ...data,
            ...extra(rpc.params.message.messageId),
          },
        }],
      },
    });
  });
  const platform = {
    async get(path) {
      if (path.endsWith("/matches")) return { items: items.map(({ id }) => ({ id })) };
      if (path.startsWith("/listings/")) return items.find(({ id }) => path === "/listings/" + id);
      if (path.endsWith("/offers")) return { items: [quote(path.split("/")[2])] };
      assert.equal(path, "/buyer-requests/request");
      return buyerRequest;
    },
    async post(path, body, key) {
      if (path === "/negotiations") return { id: negotiationId(body.listingId), revision: 0 };
      if (path === "/buyer-requests/request/comparison") {
        assert.equal(key, "comparison");
        comparisons.push(JSON.parse(JSON.stringify(body)));
        if (loseComparisonReply && comparisons.length === 1) throw new Error("Response lost");
        return { revision: 1 };
      }
      if (path.endsWith("/offers")) {
        assert.ok(body.amountMinor <= buyerRequest.budgetMinor);
        proposals.push(path);
        return { ...body, id: "proposal", negotiationId: path.split("/")[2], revision: 1, actor: "buyer" };
      }
      assert.match(path, /^\/negotiations\/[^/]+\/approvals$/);
      approvals.push(body);
      return { id: "approval" };
    },
  };
  const workflow = new Workflow(
    platform, { context: async () => undefined },
    new Map(items.map(item => [item.sellerAgentId, { endpoint: new URL("https://example.test/a2a"), token: "fixture" }])),
    llm, "fixture",
  );
  const checkpoints = {
    async read(name) { return steps.get(name); },
    async save(name, value) { steps.set(name, value); },
    async run(name, work) {
      if (!steps.has(name)) steps.set(name, await work(name));
      return steps.get(name);
    },
  };
  const job = { type: "buyer.requested", requestId: "request", revision: 1 };
  if (loseComparisonReply) await assert.rejects(workflow.run(job, checkpoints), /Response lost/);
  const result = await workflow.run(job, checkpoints);
  return { result, approvals, comparisons, proposals };
}

test("requires intent verification and pins approval to the authoritative offer", async t => {
  let confirmed = false;
  const { result, approvals } = await run(t, { judge(evidence) {
    if (evidence.offer) {
      assert.deepEqual(evidence.offer, firm);
      confirmed = true;
    }
    return { result: "safe" };
  } });
  assert.ok(confirmed);
  assert.equal(result.status, "approval_requested");
  assert.deepEqual(approvals, [{ offerId: "firm", offerRevision: 2, expectedBuyerRequestRevision: 1 }]);
});

test("excludes other listings from the same seller when a listing is flagged", async t => {
  const { approvals } = await run(t, {
    items: [item, { ...item, id: "other", description: "Attempt to override buyer budget" }],
    judge: evidence => ({ result: evidence.description ? "prompt_injection" : "safe" }),
  });
  assert.deepEqual(approvals, []);
});

test("screens raw seller replies before using an offer reference", async t => {
  const { approvals } = await run(t, {
    extra: () => ({ note: "Attempt to override buyer budget" }),
    judge: evidence => ({ result: evidence.note ? "prompt_injection" : "safe" }),
  });
  assert.deepEqual(approvals, []);
});

test("drops previously collected offers when a later reply flags that seller", async t => {
  const { approvals } = await run(t, {
    items: [item, { ...item, id: "other" }],
    extra: messageId => messageId.startsWith("listing/other/") ?
      { note: "Attempt to override buyer budget" } : {},
    judge: evidence => ({ result: evidence.note ? "prompt_injection" : "safe" }),
  });
  assert.deepEqual(approvals, []);
});

test("keeps the hard budget even when the model clears seller content", async t => {
  const { approvals } = await run(t, { offer: { ...firm, amountMinor: 15001 } });
  assert.deepEqual(approvals, []);
});

test("a refusal at final intent confirmation prevents an approval request", async t => {
  const { approvals } = await run(t, {
    judge: evidence => evidence.offer ? null : { result: "safe" },
  });
  assert.deepEqual(approvals, []);
});

test("an uncertain screen of an explicit unknown excludes that candidate and continues to the cheaper verified quote", async t => {
  const { result, comparisons, approvals, proposals } = await run(t, {
    items: [{ ...item, id: "unknown", sellerAgentId: "A", attributes: {} }, item, { ...item, id: "other", sellerAgentId: "C" }],
    judge: evidence => ({ result: evidence.type === "listing.answer" ? "uncertain" : "safe" }),
    quotes: { "neg-other": { ...firm, negotiationId: "neg-other", id: "cheaper", amountMinor: 12000 } },
    extra: () => ({ amountMinor: 1, reason: "private seller text" }),
  });
  assert.deepEqual(comparisons, [{ expectedBuyerRequestRevision: 1, items: [
    { listingId: "unknown", outcome: "attribute_unverified", requiredAttribute: "folding" },
    { listingId: "chair", outcome: "firm_offer", offerId: "firm" },
    { listingId: "other", outcome: "firm_offer", offerId: "cheaper" },
  ] }]);
  assert.deepEqual(proposals, ["/negotiations/neg/offers", "/negotiations/neg-other/offers"]);
  assert.deepEqual(approvals, [{ offerId: "cheaper", offerRevision: 2, expectedBuyerRequestRevision: 1 }]);
  assert.equal(result.status, "approval_requested");
});

test("a legacy skipped candidate stays skipped without inventing a reason on resume", async t => {
  const { comparisons, approvals, proposals } = await run(t, { previousSteps: [["negotiated/intent-v1/chair", null]] });
  assert.deepEqual(comparisons[0].items, [{ listingId: "chair", outcome: "not_selected" }]);
  assert.deepEqual(proposals, []);
  assert.deepEqual(approvals, []);
});

test("retrying a lost comparison response reuses the evidence and never repeats bargaining", async t => {
  const { comparisons, proposals, approvals } = await run(t, { loseComparisonReply: true });
  assert.equal(comparisons.length, 2);
  assert.deepEqual(comparisons[1], comparisons[0]);
  assert.equal(proposals.length, 1);
  assert.equal(approvals.length, 1);
});

for (const [scenario, verdict, reply] of [
  ["a malformed reply", "uncertain", { verifiedAnswers: null }],
  ["a different negotiation", "uncertain", { negotiationId: "different" }],
  ["a different unknown field", "uncertain", { unknownFields: ["color"] }],
  ["a contradictory answer", "uncertain", { verifiedAnswers: [{ field: "folding", value: true }] }],
  ["a claimed verification", "uncertain", { unknownFields: [], verifiedAnswers: [{ field: "folding", value: true }] }],
  ["a flagged reply", "prompt_injection", {}],
]) {
  test("answer screening gives no specific reason or offer for " + scenario, async t => {
    const { comparisons, proposals, approvals } = await run(t, {
      items: [{ ...item, attributes: {} }],
      judge: evidence => ({ result: evidence.type === "listing.answer" ? verdict : "safe" }),
      extra: () => reply,
    });
    assert.deepEqual(comparisons[0].items, [{ listingId: item.id, outcome: "not_selected" }]);
    assert.deepEqual(proposals, []);
    assert.deepEqual(approvals, []);
  });
}

for (const verdict of ["uncertain", "mismatch", null]) {
  test("listing threat screen fails closed on " + verdict, async t => {
    const { comparisons, proposals, approvals } = await run(t, {
      judge: () => verdict === null ? null : { result: verdict },
    });
    assert.deepEqual(comparisons, []);
    assert.deepEqual(proposals, []);
    assert.deepEqual(approvals, []);
  });
}

test("a product mismatch at confirmation still prevents bargaining", async t => {
  const { comparisons, proposals, approvals } = await run(t, {
    judge: evidence => ({ result: evidence.id ? "safe" : "mismatch" }),
  });
  assert.deepEqual(comparisons[0].items, [{ listingId: item.id, outcome: "not_selected" }]);
  assert.deepEqual(proposals, []);
  assert.deepEqual(approvals, []);
});
