import { randomInt, randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import twilio from "twilio";
import OpenAI from "openai";
import { classifyQuestion, voiceDemo } from "./voice-demo.js";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}
const origin = new URL(required("VOICE_DEMO_ORIGIN"));
if (origin.protocol !== "https:") throw new Error("VOICE_DEMO_ORIGIN requires HTTPS");
const account = required("TWILIO_ACCOUNT_SID");
const client = twilio(required("TWILIO_API_KEY_SID"), required("TWILIO_API_KEY_SECRET"), {
  accountSid: account, autoRetry: false, timeout: 15_000,
});
const from = required("TWILIO_FROM_NUMBER");
const to = required("TWILIO_TO_NUMBER");
const code = String(randomInt(100000, 1000000));
const demo = voiceDemo({
  origin: origin.origin, path: "/demo/" + randomUUID(), account,
  authToken: required("TWILIO_AUTH_TOKEN"), code, expiresAt: Date.now() + 15 * 60_000,
  classify: classifyQuestion(new OpenAI({ apiKey: required("OPENAI_API_KEY"), timeout: 3500, maxRetries: 0 }),
    process.env.OPENAI_MODEL || "gpt-4o-mini"),
});
const input = createInterface({ input: process.stdin, output: process.stdout });
try {
  await demo.app.listen({ host: "127.0.0.1", port: Number(process.env.VOICE_DEMO_PORT || 43179) });
  console.log("Demo keypad code:", code);
  await input.question("Press Enter to place one demo call. ");
  const call = await client.calls.create({
    from, to, url: demo.startUrl, statusCallback: demo.statusUrl,
  });
  demo.bind(call.sid);
  console.log("Call accepted. Waiting for signed callbacks.");
  const deadline = Date.now() + 180_000;
  while (!demo.callStatus() && Date.now() < deadline) await sleep(500);
  console.log("Call status:", demo.callStatus() || "unconfirmed", "Demo decision:", demo.outcome() || "pending");
  console.log("Webhook results:", demo.diagnostics().join(", ") || "none received");
} catch (error) {
  const failure = error as { code?: number | string; status?: number };
  console.error("Demo failed.", "HTTP", failure.status ?? "unknown", "Code", failure.code ?? "unknown");
  if (failure.status && error instanceof Error) console.error(error.message
    .replace(/https?:\/\/\S+/gi, "[URL]").replace(/\b[A-Z]{2}[0-9a-f]{32}\b/gi, "[SID]")
    .replace(/\+?\d{6,}/g, "[digits]").slice(0, 400));
  process.exitCode = 1;
} finally {
  input.close();
  await demo.app.close();
}
