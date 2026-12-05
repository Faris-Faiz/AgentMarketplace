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

async function run(t, { judge = () => ({ result: "safe" }), offer = firm, extra = () => ({}), items = [item] } = {}) {
  const steps = new Map();
  const approvals = [];
  const llm = {
    responses: {
      async parse(options) {
        const input = JSON.parse(options.input);
        if (options.text.format.name === "trust_verdict") return { output_parsed: { verdict: "trusted", reasons: [] } };
        assert.equal(options.store, false);
        assert.equal(options.tools, undefined);
        assert.equal(options.text.format.name, "buyer_intent_verdict");
        assert.equal(input.buyerIntent.budgetMinor, undefined);
        return { output_parsed: judge(input.untrustedSellerEvidence) };
      },
    },
  };

  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const rpc = JSON.parse(options.body);
    return Response.json({
      jsonrpc: "2.0", id: rpc.id, result: {
        kind: "message", messageId: "reply", role: "agent", parts: [{
          kind: "data", data: {
            type: "offer.firm", negotiationId: "neg", offerId: "firm", revision: 2,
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
      if (path.endsWith("/offers")) return { items: [offer] };
      if (path.endsWith("/events")) return { items: [] };
      assert.equal(path, "/buyer-requests/request");
      return buyerRequest;
    },
    async post(path, body) {
      if (path === "/negotiations") return { id: "neg", revision: 0 };
      if (path.endsWith("/offers")) {
        assert.ok(body.amountMinor <= buyerRequest.budgetMinor);
        return { ...body, id: "proposal", negotiationId: "neg", revision: 1, actor: "buyer" };
      }
      assert.equal(path, "/negotiations/neg/approvals");
      approvals.push(body);
      return { id: "approval" };
    },
  };
  const workflow = new Workflow(
    platform, { context: async () => undefined },
    new Map([["seller", { endpoint: new URL("https://example.test/a2a"), token: "fixture" }]]),
    llm, "fixture",
  );
  const result = await workflow.run({ type: "buyer.requested", requestId: "request", revision: 1 }, {
    async read(name) { return steps.get(name); },
    async save(name, value) { steps.set(name, value); },
    async run(name, work) {
      if (!steps.has(name)) steps.set(name, await work(name));
      return steps.get(name);
    },
  });
  return { result, approvals };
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
