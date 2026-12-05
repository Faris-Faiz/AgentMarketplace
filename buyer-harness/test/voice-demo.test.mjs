import assert from "node:assert/strict";
import test from "node:test";
import twilio from "twilio";
import { voiceDemo } from "../dist/voice-demo.js";

function fixture(t) {
  let clock = 1000;
  const session = voiceDemo({
    origin: "https://demo.example", path: "/demo/test", account: "ACtest", authToken: "fixture",
    code: "123456", expiresAt: 2000, now: () => clock,
    classify: async text => text.includes("meet") ? "meetup" : "unknown",
  });
  session.bind("CAtest");
  t.after(() => session.app.close());
  const post = (step, fields, signed = true) => {
    const url = "/demo/test/" + step;
    const body = { CallSid: "CAtest", AccountSid: "ACtest", ...fields };
    return session.app.inject({
      method: "POST", url, payload: new URLSearchParams(body).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signed ?
        twilio.getExpectedTwilioSignature("fixture", "https://demo.example" + url, body) : "wrong" },
    });
  };
  return { session, post, expire() { clock = 2000; } };
}

test("signed mock call verifies code, answers a question, repeats terms and approves once", async t => {
  const { session, post } = fixture(t);
  assert.match(session.initial(), /\/demo\/test\/0/);
  assert.equal((await post("start", {})).body, session.initial());
  assert.doesNotMatch(session.initial(), /ringgit/);
  assert.equal((await post(0, { Digits: "123456" }, false)).statusCode, 403);
  assert.equal((await post(0, { CallSid: "CAother", Digits: "123456" })).statusCode, 403);
  assert.match((await post(0, { Digits: "123456" })).body, /130 Malaysian ringgit/);
  assert.equal((await post(2, { SpeechResult: "yes" })).statusCode, 409);
  const answer = await post(1, { SpeechResult: "Where do we meet?" });
  assert.match(answer.body, /KL Sentral.*130 Malaysian ringgit/);
  assert.equal(session.outcome(), undefined);
  const decision = await post(2, { SpeechResult: "Yes." });
  assert.equal(session.outcome(), "approved");
  assert.equal((await post(2, { SpeechResult: "no" })).body, decision.body);
  assert.equal(session.outcome(), "approved");
});

test("unsigned trial start serves only the static greeting at every stage", async t => {
  const { session, post } = fixture(t);
  const unsigned = step => session.app.inject({ method: "POST", url: "/demo/test/" + step });
  const greeting = await unsigned("start");
  assert.equal(greeting.statusCode, 200);
  assert.match(greeting.body, /six digit demo code/);
  assert.doesNotMatch(greeting.body, /123456|ringgit/);
  await post(0, { Digits: "123456" });
  assert.equal((await unsigned("start")).body, greeting.body);
  assert.equal((await unsigned(1)).statusCode, 403);
  assert.equal(session.outcome(), undefined);
});

test("decline, failed verification, and ambiguity cannot approve", async t => {
  for (const [responses, expected] of [
    [[{ Digits: "123456" }, { SpeechResult: "No." }], "declined"],
    [[{ Digits: "111111" }, { Digits: "222222" }, { Digits: "333333" }], "pending"],
    [[{ Digits: "123456" }, { SpeechResult: "Yes, if cheaper" }, { SpeechResult: "Maybe" }], "pending"],
  ]) {
    const { session, post } = fixture(t);
    for (const [i, body] of responses.entries()) assert.equal((await post(i, body)).statusCode, 200);
    assert.equal(session.outcome(), expected);
  }
});

test("expiry and delivery callbacks cannot authorize a purchase", async t => {
  const { session, post, expire } = fixture(t);
  await post(0, { Digits: "123456" });
  expire();
  await post(1, { SpeechResult: "yes" });
  await post("status", { CallStatus: "completed" });
  assert.equal(session.outcome(), "expired");
  assert.equal(session.callStatus(), "completed");
});
