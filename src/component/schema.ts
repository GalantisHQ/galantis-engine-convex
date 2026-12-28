import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const channel = v.union(v.literal("email"), v.literal("whatsapp"));

/**
 * How far a message is.
 *
 * - `waiting`: in your database, on its way to the API. After a failure it is tried again.
 * - `queued`: the API took it.
 * - `sent`, `delivered`, `read`: as the webhook says.
 * - `failed`: it could not be sent.
 * - `refused`: the rules of Galantis Engine or your own settings stopped it. Nothing was sent.
 * - `bounced`: the address did not take it.
 * - `complained`: the person marked it as spam.
 */
export const status = v.union(
  v.literal("waiting"),
  v.literal("queued"),
  v.literal("sent"),
  v.literal("delivered"),
  v.literal("read"),
  v.literal("failed"),
  v.literal("refused"),
  v.literal("bounced"),
  v.literal("complained"),
);

/** Why a message did not arrive, and what to do about it. */
export const reason = v.object({
  /** A word for your code. New words can be added. */
  code: v.string(),
  /** What happened, for a person. */
  message: v.union(v.string(), v.null()),
  /** What to do. */
  fix: v.union(v.string(), v.null()),
  /** The page that says more. */
  docsUrl: v.union(v.string(), v.null()),
});

export default defineSchema({
  messages: defineTable({
    channel,
    to: v.string(),
    /** The subject of an email, or the name of a template. */
    subject: v.string(),
    /** What the API is sent, the same at every attempt. Gone once there is an answer. */
    body: v.union(v.string(), v.null()),
    /** The `Idempotency-Key`. */
    key: v.string(),
    status,
    reason: v.union(reason, v.null()),
    /** How often the API was asked. */
    attempts: v.number(),
    /** No attempt is made after this time. Set at the first one. */
    tryUntil: v.union(v.number(), v.null()),
    /** The next attempt. */
    next: v.union(v.id("_scheduled_functions"), v.null()),
    /** The id of the message in Galantis Engine. */
    messageId: v.union(v.string(), v.null()),
    updatedAt: v.number(),
  })
    .index("key", ["key"])
    .index("messageId", ["messageId"]),

  /** News of a message that this component does not know, or does not know yet. */
  news: defineTable({
    messageId: v.string(),
    status,
    reason: v.union(reason, v.null()),
  }).index("messageId", ["messageId"]),
});
