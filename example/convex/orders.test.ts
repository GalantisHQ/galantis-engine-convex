/// <reference types="vite/client" />
import component from "@galantis/engine-convex/test";
import { convexTest } from "convex-test";
import { describe, expect, expectTypeOf, test, vi } from "vitest";
import {
  answer,
  at,
  calls,
  channel,
  DOCS,
  error,
  ID,
  KEY,
  queued,
  SECRET,
  webhook,
} from "../../src/component/testing/standin.test";
import { api, components, internal } from "./_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { galantis } from "./galantis";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");
const HOUR = 60 * 60 * 1000;
const EMAIL = {
  to: "ada@example.com",
  category: "transactional" as const,
  subject: "Hello",
  text: "Hello Ada",
};

const start = () => {
  const t = convexTest(schema, modules);
  component.register(t);
  const told = async (event: string, data: object, options = {}) => {
    const request = await webhook(event, { message_id: ID, ...data }, options);
    return (await t.fetch("/galantis", request)).status;
  };
  return {
    t,
    place: (number = "1001") => t.mutation(api.orders.place, { number }),
    shown: async () => (await t.query(api.orders.list))[0],
    message: (id: string) => t.run((ctx) => galantis.get(ctx, id)),
    send: (more: object = {}) =>
      t.run((ctx) => galantis.sendEmail(ctx, { ...EMAIL, ...more })),
    // One timer at a time, and what it starts is done before the next: the clock tells the waits.
    run: async () => {
      while (vi.getTimerCount() > 0) {
        await vi.advanceTimersToNextTimerAsync();
        await t.finishInProgressScheduledFunctions();
      }
    },
    told,
    delivered: () =>
      told("message.delivered", { channel, delivered_at: at }, { version: 2 }),
    bounced: (bounce = "permanent") =>
      told("message.bounced", { channel, bounce, bounced_at: at }),
  };
};

describe("sending", () => {
  test("an order shows its email from waiting to delivered", async () => {
    const { place, shown, run, delivered } = start();
    await place();
    expect(await shown()).toMatchObject({ number: "1001", status: "waiting" });
    await run();
    expect(await shown()).toMatchObject({ status: "queued" });
    expect(calls.map(({ body }) => body)).toEqual([
      {
        channel: "email",
        to: "delivered@test.galantisemail.com",
        category: "transactional",
        subject: "Your order 1001 is packed",
        text: "Your order 1001 leaves today.",
      },
    ]);
    expect(await delivered()).toBe(200);
    expect(await shown()).toMatchObject({ status: "delivered", fix: null });
  });

  test("the same order twice sends one email", async () => {
    const { place, run } = start();
    await place();
    await run();
    await place();
    await run();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.key).toBe("order-1001-packed");
  });

  test("a mutation that fails sends nothing", async () => {
    const { t, run } = start();
    const failing = t.run(async (ctx) => {
      await galantis.sendEmail(ctx, EMAIL);
      throw new Error("no stock");
    });
    await expect(failing).rejects.toThrow("no stock");
    await run();
    expect(calls).toEqual([]);
  });

  test("a name that was used for another person is said at once", async () => {
    const { send } = start();
    await send({ idempotencyKey: "welcome-email" });
    await expect(
      send({ idempotencyKey: "welcome-email", to: "bob@example.com" }),
    ).rejects.toThrow("used for another message");
    await expect(send({ idempotencyKey: "short" })).rejects.toThrow("8 to 128");
  });

  test("a WhatsApp template goes the same road", async () => {
    const { t, run, message } = start();
    const id = await t.run((ctx) =>
      galantis.sendWhatsAppTemplate(ctx, {
        to: "+32470123456",
        template: { name: "order_packed", language: "en" },
        category: "transactional",
        variables: { "send.first_name": "Ada" },
      }),
    );
    answer(() => queued({ channel: "whatsapp" }));
    await run();
    expect(await message(id)).toMatchObject({ status: "queued" });
    expect(calls[0]?.body).toMatchObject({
      channel: "whatsapp",
      category: "transactional",
    });
  });

  test("a message that does not say what it is for is no code that builds", () => {
    type Sent = Parameters<typeof galantis.sendEmail>[1];
    type Template = Parameters<typeof galantis.sendWhatsAppTemplate>[1];
    expectTypeOf<Omit<Sent, "category">>().not.toExtend<Sent>();
    expectTypeOf<Omit<Template, "category">>().not.toExtend<Template>();
  });

  test("a mutation and an action can send, and a query can read too", () => {
    type Sending = Parameters<typeof galantis.sendEmail>[0];
    type Reading = Parameters<typeof galantis.get>[0];
    expectTypeOf<MutationCtx>().toExtend<Sending>();
    expectTypeOf<ActionCtx>().toExtend<Sending>();
    expectTypeOf<QueryCtx>().not.toExtend<Sending>();
    expectTypeOf<QueryCtx>().toExtend<Reading>();
    expectTypeOf<MutationCtx>().toExtend<Reading>();
    expectTypeOf<ActionCtx>().toExtend<Reading>();
  });

  test("words that are no id are no message, and no error", async () => {
    const { message } = start();
    expect(await message("order-1001")).toBeNull();
  });

  test("a key with a line end behind it is that key", async () => {
    vi.stubEnv("GALANTIS_API_KEY", `${KEY}\n`);
    const { send, run, message } = start();
    const id = await send();
    await run();
    expect(await message(id)).toMatchObject({ status: "queued" });
  });

  test.each(["", "two words", undefined])(
    "without a key (%j) nothing is called, and the log says why",
    async (key) => {
      vi.stubEnv("GALANTIS_API_KEY", key);
      const log = vi.spyOn(console, "error").mockReturnValue();
      const { send, run, message } = start();
      const id = await send();
      await run();
      expect(calls).toEqual([]);
      expect(await message(id)).toMatchObject({
        status: "failed",
        reason: { code: "options_invalid" },
      });
      expect(log.mock.lastCall?.[0]).toContain("env set GALANTIS_API_KEY");
      expect(log.mock.lastCall?.[0]).not.toContain(EMAIL.to);
    },
  );
});

describe("a failure", () => {
  test("is tried again with the same key and the same body, and a growing wait", async () => {
    const { send, run, message } = start();
    answer(
      () => "lost",
      () => ({ status: 502 }),
      () => error(503, "service_unavailable", "Try again."),
      () => error(409, "conflict", "Wait.", { details: [IN_FLIGHT] }),
      () => queued(),
    );
    const id = await send();
    await run();
    expect(await message(id)).toMatchObject({ status: "queued", attempts: 5 });
    expect(new Set(calls.map(({ key }) => key))).toEqual(
      new Set([`convex-${id}`]),
    );
    expect(new Set(calls.map(({ raw }) => raw)).size).toBe(1);
    const waits = calls.slice(1).map(({ at }, n) => at - calls[n]!.at);
    for (const [n, wait] of waits.entries()) {
      expect(wait).toBeGreaterThanOrEqual(5000 * 2 ** n * 0.75);
      expect(wait).toBeLessThanOrEqual(5000 * 2 ** n + 1000);
    }
  });

  test("waits as long as the API asks", async () => {
    const { send, run } = start();
    const headers = { "Retry-After": "90" };
    answer(
      () => error(429, "too_many_requests", "Wait.", { headers }),
      () => queued(),
    );
    await send();
    await run();
    const wait = calls[1]!.at - calls[0]!.at;
    expect(Math.round(wait / 1000)).toBe(90);
  });

  test("asks nothing of a person while it is tried again", async () => {
    const { send, message } = start();
    answer(() => error(429, "too_many_requests", "Wait, then send it again."));
    const id = await send();
    await vi.advanceTimersToNextTimerAsync();
    await vi.waitFor(async () =>
      expect(await message(id)).toMatchObject({
        status: "waiting",
        reason: { code: "too_many_requests", fix: null },
      }),
    );
  });

  test("ends before the key does, and says so", async () => {
    const { send, run, message } = start();
    answer(() => "lost");
    const id = await send();
    await run();
    expect(calls.at(-1)!.at - calls[0]!.at).toBeLessThan(24 * HOUR);
    expect(calls.at(-1)!.at - calls[0]!.at).toBeGreaterThan(15 * HOUR);
    const reason = { code: "no_answer" };
    expect(await message(id)).toMatchObject({ status: "failed", reason });
  });

  test("an action that dies halfway is made again", async () => {
    const { t, send, message } = start();
    answer(
      () => "silent",
      () => queued(),
    );
    const id = await send();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await vi.waitFor(async () =>
      expect(await message(id)).toMatchObject({ status: "queued" }),
    );
    expect(calls[1]!.key).toBe(calls[0]!.key);
    void t;
  });
});

describe("a refusal", () => {
  test("is a state with its reason and what to do, asked once", async () => {
    const { place, shown, run } = start();
    const decision = {
      ...{ admitted: false, gate: "template", reason: "category_mismatch" },
      ...{ fix: "Ask for another address.", docs_url: DOCS },
      ...{ plan_url: null, country: null },
    };
    answer(() => queued({ status: "refused", decision }));
    await place();
    await run();
    expect(calls).toHaveLength(1);
    expect(await shown()).toMatchObject({
      status: "refused",
      fix: "Ask for another address.",
    });
  });

  test.each([
    [403, "forbidden"],
    [409, "conflict"],
    [422, "validation_failed"],
  ])("a %i is asked once", async (status, code) => {
    const { send, run, message } = start();
    answer(() => error(status, code, "Change the subject."));
    const id = await send();
    await run();
    expect(calls).toHaveLength(1);
    expect(await message(id)).toMatchObject({
      status: "failed",
      reason: { code, fix: "Change the subject." },
    });
  });

  test("names the field and what is wrong with it", async () => {
    const { send, run, message } = start();
    const said = "Names have no space.";
    const wrong = { pointer: "/tags/0/name", rule: "regex", message: said };
    const read = "Read details: each one names the member in pointer.";
    answer(() => error(422, "validation_failed", read, { details: [wrong] }));
    const id = await send();
    await run();
    const { reason } = (await message(id))!;
    expect(reason).toMatchObject({
      code: "regex",
      message: `/tags/0/name: ${said}`,
    });
    expect(reason?.fix).toContain("what `message` names");
    expect(reason?.fix).not.toContain("details");
  });

  test.each([
    [401, "unauthenticated", []],
    [403, "forbidden", [{ ...IN_FLIGHT, rule: "insufficient_scope" }]],
  ])(
    "of the key (%i) says how to set another",
    async (status, code, details) => {
      const { send, run, message } = start();
      answer(() => error(status, code, "Send another.", { details }));
      const id = await send();
      await run();
      expect((await message(id))?.reason?.fix).toContain(
        "npx convex env set GALANTIS_API_KEY",
      );
    },
  );
});

describe("a webhook", () => {
  test("with a wrong signature changes nothing", async () => {
    const { place, shown, run, told } = start();
    await place();
    await run();
    const data = { channel, delivered_at: at };
    const wrong = { version: 2, secret: "another" };
    expect(await told("message.delivered", data, wrong)).toBe(401);
    expect(await shown()).toMatchObject({ status: "queued" });
  });

  test("is asked for again while there is no secret", async () => {
    const log = vi.spyOn(console, "warn").mockReturnValue();
    vi.stubEnv("GALANTIS_WEBHOOK_SECRET", undefined);
    expect(await start().delivered()).toBe(503);
    expect(log.mock.lastCall?.[0]).toContain("GALANTIS_WEBHOOK_SECRET");
    vi.stubEnv("GALANTIS_WEBHOOK_SECRET", `${SECRET}\n`);
    expect(await start().delivered()).toBe(200);
  });

  test("that says an email came back for now is not the end", async () => {
    const { place, shown, run, delivered, bounced } = start();
    await place();
    await run();
    await bounced("transient");
    expect(await shown()).toMatchObject({ status: "bounced" });
    expect((await shown())?.fix).toContain("can still arrive");
    await delivered();
    expect(await shown()).toMatchObject({ status: "delivered", fix: null });
    await bounced("transient");
    expect(await shown()).toMatchObject({ status: "delivered" });
  });

  test("that says an email came back for good counts after one for now", async () => {
    const { place, shown, run, bounced } = start();
    await place();
    await run();
    await bounced("transient");
    await bounced();
    expect((await shown())?.fix).toContain("another one");
  });

  test("twice or out of order never takes a status back", async () => {
    const { place, shown, run, told, delivered, bounced } = start();
    const sent = () =>
      told("message.sent", { channel, sent_at: at }, { version: 2 });
    await place();
    await run();
    await delivered();
    await delivered();
    await sent();
    expect(await shown()).toMatchObject({ status: "delivered" });
    await bounced();
    await delivered();
    expect(await shown()).toMatchObject({ status: "bounced" });
    expect((await shown())?.fix).toContain("another one");
    await told("message.complained", { channel, complained_at: at });
    await bounced();
    expect(await shown()).toMatchObject({ status: "complained" });
  });

  test("that is faster than the answer counts once the answer is there", async () => {
    const { place, shown, run, delivered } = start();
    await place();
    expect(await delivered()).toBe(200);
    expect(await shown()).toMatchObject({ status: "waiting" });
    await run();
    expect(await shown()).toMatchObject({ status: "delivered" });
  });

  test("of another kind is taken and left", async () => {
    expect(await start().told("contact.updated", {})).toBe(200);
  });
});

test("the clean-up removes what is old, and leaves the rest", async () => {
  const { t, send, run, message } = start();
  const old: string[] = [];
  for (let n = 0; n < 201; n += 1) old.push(await send());
  await run();
  await vi.advanceTimersByTimeAsync(3 * 24 * HOUR);
  const young = await send();
  const clean = (days: number) =>
    t.mutation(components.galantis.messages.cleanUp, { days });
  await expect(clean(1)).rejects.toThrow("2 or more");
  await clean(2);
  await run();
  for (const id of [old[0]!, old[200]!]) expect(await message(id)).toBeNull();
  expect(await message(young)).toMatchObject({ status: "queued" });
});

test("the cron is one that Convex takes, and it cleans up", async () => {
  // A cron names a function of the app: one of a component stops the whole push, here too.
  await import("./crons");
  const { t, send, run, message } = start();
  const old = await send();
  await run();
  await vi.advanceTimersByTimeAsync(31 * 24 * HOUR);
  await t.mutation(internal.crons.removeOldMessages);
  expect(await message(old)).toBeNull();
});

const IN_FLIGHT = {
  ...{ pointer: "/", rule: "idempotency_in_flight" },
  message: "The first call is not done.",
};
