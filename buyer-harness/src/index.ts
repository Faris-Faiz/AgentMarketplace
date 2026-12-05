import { createHash, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import Fastify from "fastify";
import OpenAI from "openai";
import pg from "pg";
import { z } from "zod";
import { id, job, meetupEvent } from "./contracts.js";
import { Steps, Store } from "./store.js";
import { message, PendingTask, Platform } from "./transport.js";
import { Workflow } from "./workflow.js";

const token = z.string().min(24);
const endpoint = z.url().transform(value => new URL(value)).refine(url =>
  !url.username && !url.password &&
  (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))));
const config = z.object({
  DATABASE_URL: z.string().min(1),
  PLATFORM_ORIGIN: endpoint,
  BUYER_PLATFORM_TOKEN: token,
  DISPATCHER_TOKEN: token,
  BUYER_ORIGIN: endpoint,
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),
  BUYER_PORT: z.coerce.number().int().min(1).max(65535).default(4300),
  SELLER_PEERS: z.string().transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "Expected a JSON map of seller agents" });
      return z.NEVER;
    }
  }).pipe(z.record(id, z.object({ endpoint, token }))),
});

const parsed = config.safeParse(process.env);
if (!parsed.success) {
  throw new Error("Invalid buyer harness environment: " + parsed.error.issues.map(issue => issue.path.join(".")).join(", "));
}

const env = parsed.data;
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000 });
pool.on("error", () => process.stderr.write("Buyer harness lost an idle database connection\n"));
const store = new Store(pool);
const platform = new Platform(env.PLATFORM_ORIGIN, env.BUYER_PLATFORM_TOKEN);
const ai = new OpenAI({ apiKey: env.OPENAI_API_KEY, timeout: 12_000, maxRetries: 0 });
const workflow = new Workflow(platform, store, new Map(Object.entries(env.SELLER_PEERS)), ai, env.OPENAI_MODEL);
const app = Fastify({ bodyLimit: 64 * 1024 });
const digest = (value: string) => createHash("sha256").update(value).digest();
const dispatchCredential = digest("Bearer " + env.DISPATCHER_TOKEN);
const authorized = (header: string | undefined) => timingSafeEqual(digest(header ?? ""), dispatchCredential);

app.get("/.well-known/agent-card.json", async () => ({
  name: "Marketplace buyer agent",
  description: "Finds listings, negotiates with seller agents and coordinates buyer-approved meetups.",
  protocolVersion: "0.3.0",
  version: "0.1.0",
  url: new URL("/a2a", env.BUYER_ORIGIN).href,
  preferredTransport: "JSONRPC",
  capabilities: { streaming: false, pushNotifications: false },
  securitySchemes: { dispatcherBearer: { type: "http", scheme: "bearer" } },
  security: [{ dispatcherBearer: [] }],
  defaultInputModes: ["application/json"],
  defaultOutputModes: ["application/json"],
  skills: [{
    id: "marketplace-meetup-events", name: "Marketplace meetup status",
    description: "Receives platform notifications about confirmed or canceled bookings.",
    tags: ["marketplace", "meetups"],
  }],
}));

app.post("/internal/jobs", async (request, reply) => {
  if (!authorized(request.headers.authorization)) return reply.code(401).send({ code: "unauthorized" });
  const input = job.safeParse(request.body);
  if (!input.success || input.data.type === "meetup.confirmed" || input.data.type === "meetup.canceled") {
    return reply.code(400).send({ code: "invalid_job" });
  }
  const event = input.data;
  const key = event.type === "buyer.requested" ? event.type + "/" + event.requestId + "/" + event.revision :
    event.type + "/" + event.dealId;
  const jobId = await store.enqueue("platform-jobs", key, event);
  return reply.code(202).send({ jobId });
});

app.get<{ Params: { id: string } }>("/internal/jobs/:id", async (request, reply) => {
  if (!authorized(request.headers.authorization)) return reply.code(401).send({ code: "unauthorized" });
  const result = await store.task(request.params.id, "platform-jobs");
  return result ?? reply.code(404).send({ code: "job_not_found" });
});

const rpc = z.object({
  jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number(), z.null()]),
  method: z.string(), params: z.unknown(),
});
const messageRequest = z.object({ message });
const taskRequest = z.object({ id: z.string().max(128) });
const dispatcher = "platform-a2a";
app.post("/a2a", async (request, reply) => {
  if (!authorized(request.headers.authorization)) return reply.code(401).send({ code: "unauthorized" });
  const incoming = rpc.safeParse(request.body);
  const rpcId = incoming.success ? incoming.data.id : null;
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: rpcId, error: { code, message } });
  if (!incoming.success) return error(-32600, "Invalid Request");
  const { method, params } = incoming.data;
  let taskId: string | null;
  switch (method) {
    case "message/send": {
      const sent = messageRequest.safeParse(params);
      if (!sent.success || sent.data.message.role !== "user") return error(-32602, "Invalid params");
      const event = meetupEvent.safeParse(sent.data.message.parts[0].data);
      if (!event.success) return error(-32602, "Invalid meetup event");
      taskId = await store.enqueue(dispatcher, sent.data.message.messageId, event.data);
      if (!taskId) return error(-32602, "Message ID has a different payload");
      break;
    }
    case "tasks/get":
    case "tasks/cancel": {
      const task = taskRequest.safeParse(params);
      if (!task.success) return error(-32602, "Invalid params");
      taskId = task.data.id;
      if (!await store.task(taskId, dispatcher)) return error(-32001, "Task not found");
      if (method === "tasks/cancel" && !await store.cancel(taskId, dispatcher)) {
        return error(-32002, "Task cannot be canceled");
      }
      break;
    }
    default: return error(-32601, "Method not found");
  }
  const task = await store.task(taskId, dispatcher);
  return {
    jsonrpc: "2.0", id: rpcId,
    result: { kind: "task", id: taskId, contextId: taskId, status: { state: task?.state } },
  };
});

const shutdown = new AbortController();
await store.initialize();
await app.listen({ host: "0.0.0.0", port: env.BUYER_PORT });

async function processJobs() {
  while (!shutdown.signal.aborted) {
    try {
      const work = await store.claim();
      if (!work) {
        await sleep(500, undefined, { signal: shutdown.signal });
        continue;
      }
      try {
        const result = await workflow.run(work.payload, new Steps(store, work.id, work.token));
        await store.settle(work.id, work.token, "completed", result);
      } catch (error) {
        const pending = error instanceof PendingTask;
        const retry = work.attempts < (pending ? 120 : 12);
        // A seller that has not replied yet is normal; anything else is worth a line in the log.
        if (!pending) {
          const reason = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
          process.stderr.write(`Buyer job ${work.id.slice(0, 8)} attempt ${work.attempts} ${retry ? "will retry" : "failed"}: ${reason}\n`);
        }
        await store.settle(
          work.id, work.token, retry ? "working" : "failed",
          retry ? null : { code: pending ? "seller_task_timeout" : "workflow_failed" },
          pending ? 2 : Math.min(60, 2 ** work.attempts),
        );
      }
    } catch {
      if (!shutdown.signal.aborted) {
        process.stderr.write("Buyer harness worker could not reach its queue\n");
        await sleep(2000);
      }
    }
  }
}

const worker = processJobs();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    shutdown.abort();
    await app.close();
    await worker;
    await pool.end();
  });
}
