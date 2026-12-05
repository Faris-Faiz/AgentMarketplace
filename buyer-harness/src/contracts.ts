import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const revision = z.number().int().nonnegative();
export const instant = z.iso.datetime({ offset: true });
export const currency = z.string().regex(/^[A-Z]{3}$/);
const money = z.number().int().positive();
const attribute = z.union([z.string().max(500), z.number(), z.boolean()]);
const attributes = z.record(z.string(), attribute);

export const windowSchema = z.object({ startAt: instant, endAt: instant, timeZone: z.string() })
  .refine(window => Date.parse(window.startAt) < Date.parse(window.endAt));
export const buyerRequest = z.object({
  id, revision, status: z.enum(["active", "canceled", "closed"]),
  query: z.string().max(1000), budgetMinor: money, currency: currency.default("MYR"),
  location: z.string().nullable(), attributes: attributes.default({}),
});
export const matches = z.object({ items: z.array(z.object({ id })).max(100) });
export const listing = z.object({
  id, revision, sellerAgentId: id.nullable(), status: z.enum(["published", "draft", "sold", "archived"]),
  title: z.string().max(500), location: z.string().max(500).nullable(),
  description: z.string().max(8000).optional(),
  askingMinor: money, currency, attributes,
});
export const negotiation = z.object({ id, revision });
export const offer = z.object({
  id, negotiationId: id, revision, amountMinor: money, currency,
  kind: z.enum(["propose", "counter", "firm"]), actor: z.enum(["buyer", "seller"]),
  conditions: z.string().max(2000),
  expiresAt: instant.nullable(),
});
export const approval = z.object({ id, expiresAt: instant });
export const deal = z.object({
  id, negotiationId: id, sellerAgentId: id.nullable(),
  status: z.enum(["approved", "canceled"]),
  timeZone: z.string().default("Asia/Kuala_Lumpur"),
  meetupWindow: windowSchema.optional(),
  preauthorizedWindow: windowSchema.optional(),
});
export const meetupOptions = z.object({
  expiresAt: instant.nullable(),
  slots: z.array(z.object({ slotId: id, startsAt: instant, endsAt: instant, timeZone: z.string() })),
});
export const meetup = z.object({
  id, dealId: id, bookingVersion: revision, status: z.enum(["confirmed", "canceled"]),
});

export const listingAnswer = z.object({
  type: z.literal("listing.answer"), negotiationId: id,
  verifiedAnswers: z.array(z.object({ field: z.string(), value: attribute })).max(50),
  unknownFields: z.array(z.string()).max(50),
});
export const offerReply = z.discriminatedUnion("type", [
  z.object({ type: z.literal("offer.decline"), negotiationId: id, reason: z.string().max(500) }),
  ...(["offer.counter", "offer.firm"] as const).map(type =>
    z.object({ type: z.literal(type), negotiationId: id, offerId: id, revision })),
]);
export const meetupReply = z.object({
  type: z.literal("meetup.options.reply"), dealId: id,
  slotIds: z.array(id), expiresAt: instant,
});
export const meetupEvent = z.object({
  type: z.enum(["meetup.confirmed", "meetup.canceled"]),
  dealId: id, meetupId: id, bookingVersion: revision,
});
export const job = z.discriminatedUnion("type", [
  z.object({ type: z.literal("buyer.requested"), requestId: id, revision }),
  z.object({ type: z.literal("deal.approved"), dealId: id }),
  meetupEvent,
]);
export type Job = z.infer<typeof job>;
