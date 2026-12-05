import { createHash } from "node:crypto";
import { z } from "zod";

export const stableId = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export class HttpError extends Error {
  constructor(readonly status: number) {
    super("Upstream HTTP " + status);
  }
}

export class PendingTask extends Error {}
export class SellerProtocolError extends Error {}

export async function request(url: URL, token: string, body?: unknown, key?: string): Promise<unknown> {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: "Bearer " + token,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(response.status);
  }
  return response.status === 204 ? null : response.json();
}

export class Platform {
  constructor(private origin: URL, private token: string) {}

  async get<S extends z.ZodType>(path: string, schema: S): Promise<z.output<S>> {
    return schema.parse(await request(new URL("/v1" + path, this.origin), this.token));
  }

  async post<S extends z.ZodType>(
    path: string, body: unknown, key: string, schema: S,
  ): Promise<z.output<S>> {
    return schema.parse(await request(new URL("/v1" + path, this.origin), this.token, body, key));
  }
}

export const message = z.object({
  kind: z.literal("message"), messageId: z.string(), role: z.enum(["user", "agent"]),
  contextId: z.string().optional(),
  parts: z.array(z.object({ kind: z.literal("data"), data: z.record(z.string(), z.unknown()) })).length(1),
});
const responseMessage = message.extend({ role: z.literal("agent") });
const task = z.object({
  kind: z.literal("task"), id: z.string(), contextId: z.string(),
  status: z.object({ state: z.string(), message: responseMessage.optional() }),
  artifacts: z.array(z.object({
    parts: z.array(z.object({ kind: z.literal("data"), data: z.record(z.string(), z.unknown()) })),
  })).optional(),
});
const rpcResult = z.object({ jsonrpc: z.literal("2.0"), id: z.string(), result: z.unknown() });
export type Peer = { endpoint: URL; token: string };
export type PeerCursor = { taskId: string; contextId: string };
export type PeerReply = { data: Record<string, unknown>; contextId?: string; taskId?: string };

export async function send(
  peer: Peer, messageId: string, data: Record<string, unknown>, contextId: string | undefined,
  cursor: PeerCursor | undefined, saveCursor: (cursor: PeerCursor) => Promise<void>,
): Promise<PeerReply> {
  const rpcId = cursor ? stableId(messageId, "poll") : messageId;
  const body = cursor ? {
    method: "tasks/get", params: { id: cursor.taskId },
  } : {
    method: "message/send",
    params: { message: { kind: "message", role: "user", messageId, contextId, parts: [{ kind: "data", data }] } },
  };
  const reply = rpcResult.parse(await request(peer.endpoint, peer.token, { jsonrpc: "2.0", id: rpcId, ...body }));
  if (reply.id !== rpcId) throw new SellerProtocolError("A2A reply ID mismatch");
  const direct = responseMessage.safeParse(reply.result);
  if (direct.success && !cursor) {
    if (contextId && direct.data.contextId && contextId !== direct.data.contextId) {
      throw new SellerProtocolError("A2A message context mismatch");
    }
    return { data: direct.data.parts[0].data, contextId: direct.data.contextId ?? contextId };
  }

  const result = task.parse(reply.result);
  if ((cursor && cursor.taskId !== result.id) ||
      ((cursor?.contextId ?? contextId) && (cursor?.contextId ?? contextId) !== result.contextId)) {
    throw new SellerProtocolError("A2A task binding mismatch");
  }
  if (["submitted", "working"].includes(result.status.state)) {
    if (!cursor) await saveCursor({ taskId: result.id, contextId: result.contextId });
    throw new PendingTask();
  }
  if (result.status.state !== "completed") throw new SellerProtocolError("Seller task did not complete");
  const parts = result.status.message?.parts ?? result.artifacts?.flatMap(artifact => artifact.parts);
  if (parts && parts.length !== 1) throw new SellerProtocolError("Expected one seller reply data part");
  return { data: parts?.[0].data ?? {}, taskId: result.id, contextId: result.contextId };
}
