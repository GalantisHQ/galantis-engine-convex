import { v } from "convex/values";
import type { Infer } from "convex/values";
import { api, internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import {
  env,
  internalAction,
  internalMutation,
  mutation,
  query,
} from "./_generated/server.js";
import type { MutationCtx } from "./_generated/server.js";
import { channel, reason, status } from "./schema.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const API = "https://api.engine.galantis.com/api/v1";
/** What this component calls itself on each call. A test holds the version to that of package.json. */
const CLIENT = "convex/1.0.1";

/**
 * The API keeps an `Idempotency-Key` for 24 hours. The last attempt is well within them, so no
 * attempt can send a message a second time.
 */
const TRY_FOR = 20 * HOUR;
const FIRST_WAIT = 5 * SECOND;
const LONGEST_WAIT = HOUR;
/** An attempt that has said nothing after this long is taken for lost. */
const LOST_AFTER = 2 * MINUTE;

/** A status never goes back: news counts only when its number is higher. */
const RANK: Record<Infer<typeof status>, number> = {
  waiting: 0,
  queued: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 5,
  refused: 5,
  bounced: 5,
  complained: 6,
};

/** An email that came back for now can still be delivered, or come back for good. */
const rank = ({
  status,
  reason,
}: Pick<Doc<"messages">, "status" | "reason">): number =>
  status === "bounced" && reason?.code === "transient" ? 2.5 : RANK[status];

/** Puts a message in the table, in the transaction of the mutation that calls it. */
export const send = mutation({
  args: {
    channel,
    to: v.string(),
    subject: v.string(),
    body: v.string(),
    key: v.optional(v.string()),
  },
  returns: v.id("messages"),
  handler: async (ctx, { key, ...message }) => {
    if (key !== undefined) {
      if (!/^[\x21-\x7e]{8,128}$/.test(key))
        throw new Error(
          "`idempotencyKey` is 8 to 128 letters, digits and signs, without a space.",
        );
      const first = await ctx.db
        .query("messages")
        .withIndex("key", (q) => q.eq("key", key))
        .first();
      if (first) {
        const same = (["channel", "to", "subject"] as const).every(
          (name) => first[name] === message[name],
        );
        if (same) return first._id;
        throw new Error(
          "This `idempotencyKey` was used for another message. Give each message its own, with the id of the order or the person in it.",
        );
      }
    }
    const id = await ctx.db.insert("messages", {
      ...message,
      key: key ?? "",
      status: "waiting",
      reason: null,
      attempts: 0,
      tryUntil: null,
      next: null,
      messageId: null,
      updatedAt: Date.now(),
    });
    const next = await ctx.scheduler.runAfter(0, internal.messages.deliver, {
      id,
    });
    await ctx.db.patch("messages", id, { next, key: key ?? `convex-${id}` });
    return id;
  },
});

/** How far a message is. A query that calls this runs again when it changes. */
export const get = query({
  // Words, not an id: a browser may send anything, and what is no id is no message.
  args: { id: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("messages"),
      channel,
      to: v.string(),
      subject: v.string(),
      status,
      reason: v.union(reason, v.null()),
      attempts: v.number(),
      messageId: v.union(v.string(), v.null()),
      createdAt: v.number(),
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("messages", args.id);
    const row = id && (await ctx.db.get("messages", id));
    if (!row) return null;
    const { channel, to, subject, status, attempts, messageId } = row;
    // While it waits it is tried again by itself. A `fix` would ask a person to send it twice.
    const reason =
      status === "waiting" && row.reason
        ? { ...row.reason, fix: null }
        : row.reason;
    return {
      id: row._id,
      ...{ channel, to, subject, status, reason, attempts, messageId },
      createdAt: row._creationTime,
      updatedAt: row.updatedAt,
    };
  },
});

/** Removes what is older than `days`, some at a time until nothing is left. */
export const cleanUp = mutation({
  args: { days: v.number() },
  returns: v.null(),
  handler: async (ctx, { days }) => {
    if (!(days >= 2))
      throw new Error(
        "`days` is 2 or more: a message can wait for the API for most of a day.",
      );
    const before = Date.now() - days * DAY;
    const many = 200;
    let removed = 0;
    for (const table of ["messages", "news"] as const) {
      const old = await ctx.db
        .query(table)
        .withIndex("by_creation_time", (q) => q.lt("_creationTime", before))
        .take(many);
      for (const { _id } of old) await ctx.db.delete(_id);
      removed = Math.max(removed, old.length);
    }
    if (removed === many)
      await ctx.scheduler.runAfter(0, api.messages.cleanUp, { days });
    return null;
  },
});

/** What an attempt came to. */
const outcome = v.union(
  v.object({ is: v.literal("queued"), messageId: v.string() }),
  v.object({
    is: v.literal("refused"),
    messageId: v.union(v.string(), v.null()),
    reason,
  }),
  v.object({ is: v.literal("failed"), reason }),
  /** It can go well another time, `after` so many milliseconds if the API said so. */
  v.object({
    is: v.literal("again"),
    after: v.union(v.number(), v.null()),
    reason,
  }),
);
type Outcome = Infer<typeof outcome>;

/** One attempt. */
export const deliver = internalAction({
  args: { id: v.id("messages") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const call = await ctx.runMutation(internal.messages.begin, { id });
    if (!call) return null;
    const result = await ask(call.body, call.key);
    await ctx.runMutation(internal.messages.settle, {
      id,
      attempt: call.attempt,
      result,
    });
    return null;
  },
});

/**
 * Counts an attempt, and plans the next before this one is made. Convex does not run an action
 * again that died halfway: then the planned one runs, with the same key and the same body.
 */
export const begin = internalMutation({
  args: { id: v.id("messages") },
  returns: v.union(
    v.null(),
    v.object({ body: v.string(), key: v.string(), attempt: v.number() }),
  ),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get("messages", id);
    if (!row || row.status !== "waiting" || row.body === null) return null;
    const now = Date.now();
    const tryUntil = row.tryUntil ?? now + TRY_FOR;
    if (now > tryUntil) {
      await finish(ctx, row, {
        status: "failed",
        reason: row.reason ?? NO_ANSWER,
      });
      return null;
    }
    const attempt = row.attempts + 1;
    const next = await ctx.scheduler.runAfter(
      LOST_AFTER + waitAfter(attempt),
      internal.messages.deliver,
      { id },
    );
    await ctx.db.patch("messages", id, { attempts: attempt, tryUntil, next });
    return { body: row.body, key: row.key, attempt };
  },
});

export const settle = internalMutation({
  args: { id: v.id("messages"), attempt: v.number(), result: outcome },
  returns: v.null(),
  handler: async (ctx, { id, attempt, result }) => {
    const row = await ctx.db.get("messages", id);
    if (!row || row.status !== "waiting") return null;

    if (result.is === "again") {
      // An attempt that was taken for lost says nothing about the one that came after it.
      if (row.attempts !== attempt) return null;
      const wait = result.after ?? waitAfter(attempt);
      if (Date.now() + wait > (row.tryUntil ?? 0)) {
        await finish(ctx, row, { status: "failed", reason: result.reason });
        return null;
      }
      if (row.next) await ctx.scheduler.cancel(row.next);
      const next = await ctx.scheduler.runAfter(
        wait,
        internal.messages.deliver,
        { id },
      );
      await ctx.db.patch("messages", id, { next, reason: result.reason });
      return null;
    }

    await finish(ctx, row, {
      status: result.is,
      reason: result.is === "queued" ? null : result.reason,
      messageId: result.is === "failed" ? null : result.messageId,
    });
    return null;
  },
});

/** Ends the attempts, lets go of the text, and takes the news that came before the answer. */
async function finish(
  ctx: MutationCtx,
  row: Doc<"messages">,
  end: Pick<Doc<"messages">, "status" | "reason"> & {
    messageId?: string | null;
  },
): Promise<void> {
  if (row.next) await ctx.scheduler.cancel(row.next);
  const messageId = end.messageId ?? null;
  await ctx.db.patch("messages", row._id, {
    ...{ ...end, messageId, body: null, next: null, updatedAt: Date.now() },
  });
  if (end.status === "failed")
    console.error(
      `Message ${row._id} failed: ${end.reason?.code}. ${end.reason?.fix ?? ""}`,
    );
  if (messageId === null) return;
  const early = await ctx.db
    .query("news")
    .withIndex("messageId", (q) => q.eq("messageId", messageId))
    .collect();
  for (const one of early) {
    await advance(ctx, row._id, one.status, one.reason);
    await ctx.db.delete("news", one._id);
  }
}

/** Takes what a webhook said. It may say it twice, and in any order. */
export const tell = internalMutation({
  args: {
    messageId: v.string(),
    status,
    reason: v.union(reason, v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { messageId, status, reason }) => {
    const row = await ctx.db
      .query("messages")
      .withIndex("messageId", (q) => q.eq("messageId", messageId))
      .first();
    if (row) await advance(ctx, row._id, status, reason);
    else await ctx.db.insert("news", { messageId, status, reason });
    return null;
  },
});

async function advance(
  ctx: MutationCtx,
  id: Id<"messages">,
  status: Doc<"messages">["status"],
  reason: Doc<"messages">["reason"],
): Promise<void> {
  const row = await ctx.db.get("messages", id);
  if (!row || rank({ status, reason }) <= rank(row)) return;
  await ctx.db.patch("messages", id, { status, reason, updatedAt: Date.now() });
}

/** Twice as long after each attempt, and a part of it by chance. */
function waitAfter(attempt: number): number {
  const wait = Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** (attempt - 1));
  return Math.round(wait * (0.75 + Math.random() / 4));
}

// ── The call ───────────────────────────────────────────────────────────────

const NO_ANSWER: Infer<typeof reason> = {
  code: "no_answer",
  message: "The API gave no answer that says what became of the message.",
  fix: "Look for the message in the log of your project before you send it again: an attempt may have reached the API.",
  docsUrl: null,
};

/** For a `fix` that sends the reader to `details` or `pointer`: a message does not hold those. */
const DETAIL_FIX =
  "Correct what `message` names. Then send the message again, with a new `idempotencyKey`.";
const KEY_FIX =
  "Set a key that may send messages: `npx convex env set GALANTIS_API_KEY <your key>`. Then send the message again, with a new `idempotencyKey`.";

async function ask(body: string, key: string): Promise<Outcome> {
  // A key that was pasted can have a line end behind it. In a test there may be none.
  const apiKey = (env.GALANTIS_API_KEY ?? "").trim();
  if (!/^[\x21-\x7e]+$/.test(apiKey))
    return {
      is: "failed",
      reason: {
        code: "options_invalid",
        message: "`GALANTIS_API_KEY` is empty, or is no API key.",
        fix: KEY_FIX,
        docsUrl: null,
      },
    };
  const base = env.GALANTIS_API_URL ?? API;
  if (!base.startsWith("https://"))
    return {
      is: "failed",
      reason: {
        code: "options_invalid",
        message: "`GALANTIS_API_URL` is not an https address.",
        fix: "Leave it out to use Galantis Engine.",
        docsUrl: null,
      },
    };
  let response: Response;
  let answer: unknown;
  try {
    response = await fetch(`${base}/messages`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Galantis-Client": CLIENT,
        "Idempotency-Key": key,
      },
      body,
    });
    answer = await response.json();
  } catch {
    // Its words are left out: they can hold a part of the call.
    return { is: "again", after: null, reason: NO_ANSWER };
  }
  return response.ok
    ? accepted(record(answer))
    : declined(response, record(record(answer).error));
}

/** The API took the call. The message is in its queue, or its rules refused it. */
function accepted(answer: Record<string, unknown>): Outcome {
  const messageId = text(answer.id);
  if (answer.status === "refused") {
    const decision = record(answer.decision);
    const reason = {
      code: text(decision.reason) ?? "refused",
      message: null,
      fix: text(decision.fix),
      docsUrl: text(decision.docs_url),
    };
    return { is: "refused", messageId, reason };
  }
  if (messageId === null)
    return { is: "again", after: null, reason: NO_ANSWER };
  return { is: "queued", messageId };
}

/** The API did not take the call. Some of these pass, and the others need a person. */
function declined(
  { status, headers }: Response,
  error: Record<string, unknown>,
): Outcome {
  const details = Array.isArray(error.details) ? error.details.map(record) : [];
  // The first detail says more than the error: the rule, the field and what is wrong with it.
  const [detail = {}] = details;
  const rule = text(detail.rule);
  const wrong = text(detail.message);
  const field = text(detail.pointer);
  const said = text(error.fix);
  const reason = {
    code: rule ?? text(error.code) ?? `http_${status}`,
    message:
      wrong && field ? `${field}: ${wrong}` : (wrong ?? text(error.message)),
    fix:
      status === 401 || rule === "insufficient_scope"
        ? KEY_FIX
        : (details.map(({ fix }) => text(fix)).find(Boolean) ??
          (/\b(details|pointer)\b/.test(said ?? "") ? DETAIL_FIX : said)),
    docsUrl: text(error.docs_url),
  };
  const inFlight = details.some(({ rule }) => rule === "idempotency_in_flight");
  if (status !== 429 && status < 500 && !(status === 409 && inFlight))
    return { is: "failed", reason };
  const asked = headers.get("Retry-After") ?? "";
  const after = /^\d{1,7}$/.test(asked) ? Number(asked) * SECOND : null;
  return { is: "again", after, reason };
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
