import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProfile } from "../dist/profile.js";
import { bidBounds, chooseBid } from "../dist/strategy.js";

const profile = loadProfile(new URL("../../agents/buyer/", import.meta.url));
const state = { query: "lamp", item: "Lamp", askingMinor: 13000, budgetMinor: 12000, round: 1, rounds: 3, sellerOffers: [{ kind: "counter", amountMinor: 13000 }], myBids: [10400] };
const model = parsed => ({ responses: { parse: async () => ({ output_parsed: parsed }) } });

test("the buyer soul and skills load from Markdown", () => {
  assert.match(profile.soul, /buyer's agent/);
  assert.deepEqual(profile.skills.map(skill => skill.name).sort(), ["anchor-and-concede", "budget-discipline", "close-when-good", "read-the-seller"]);
});

test("bids stay within budget, the seller's counter and the buyer's own earlier bid", async () => {
  assert.deepEqual(bidBounds(state), { low: 10400, high: 12000 });
  const ask = amountMinor => chooseBid(model({ amountMinor, rationale: "r", message: "Hello, here is my bid.", skills: ["anchor-and-concede", "invented"] }), "m", profile, state, 11000);
  assert.equal((await ask(99999)).amountMinor, 12000);
  assert.equal((await ask(100)).amountMinor, 10400);
  assert.equal((await ask(11500)).amountMinor, 11500);
  assert.deepEqual((await ask(11500)).skills, ["anchor-and-concede"]);
  assert.equal(await chooseBid(model(null), "m", profile, { ...state, myBids: [12500] }, 11000), null);
});

test("model failure or an empty profile falls back to the fixed ladder", async () => {
  const broken = { responses: { parse: async () => { throw new Error("down"); } } };
  const failed = await chooseBid(broken, "m", profile, state, 11000);
  assert.deepEqual([failed.amountMinor, failed.source], [11000, "fallback"]);
  const bare = await chooseBid(model({ amountMinor: 12000, rationale: "r", message: "m", skills: [] }), "m", { soul: "", skills: [] }, state, 99999);
  assert.deepEqual([bare.amountMinor, bare.source], [12000, "fallback"]);
});

test("prices quoted in sen are rewritten as ringgit", async () => {
  const { inRinggit } = await import("../dist/strategy.js");
  assert.equal(inRinggit("My best and final is 279900, happy to proceed.", [279900]), "My best and final is RM2,799, happy to proceed.");
  assert.equal(inRinggit("I can do RM2,850 and keep 12GB.", [285000]), "I can do RM2,850 and keep 12GB.");
  assert.equal(inRinggit("RM 279900 works", [279900]), "RM2,799 works");
});
