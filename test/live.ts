/// <reference types="vite/client" />
// The component against the real API, on a test environment, with a sandbox key. Not part of `npm test`.
//   GALANTIS_TEST_KEY=... GALANTIS_TEST_API=https://<host of a test environment> npm run live
// Convex itself is the stand-in of `convex-test`: the tables, the scheduler and the environment. The
// calls of `fetch` are real, and go to the test environment in the place of our own address.
// It stops before the first email when the key is not a sandbox key, refuses the address of
// production, writes only to the sandbox's own recipients and never prints the key.
import component from "@galantis/engine-convex/test";
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import type { Email, Message } from "@galantis/engine-convex";
import { galantis } from "../example/convex/galantis";
import schema from "../example/convex/schema";

const { GALANTIS_TEST_KEY: key = "", GALANTIS_TEST_API: api = "" } =
  process.env;
const API = "https://api.engine.galantis.com/api/v1/";
const stamp = `live-${Date.now()}`;
const real = globalThis.fetch;

/** Each call the component made: under which key, and the id the API answered. */
const calls: { key: string | null; id: unknown }[] = [];
/** A call to another address than ours. The component would take the error for a lost line. */
const strangers: string[] = [];
let loseNext = false;

const lead =
  (base: string): typeof fetch =>
  async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(API)) {
      strangers.push(new URL(url).host);
      throw new Error("A call to another address.");
    }
    // The rows of Convex have an id that no other row ever has. Those of `convex-test` are counted
    // from the same number in each run, and the API knows a key of an earlier run for a day.
    const headers = new Headers(init?.headers);
    const given = headers.get("Idempotency-Key") ?? "";
    if (/^convex-0+\d+messages$/.test(given))
      headers.set("Idempotency-Key", `${given}-${stamp}`);
    const to = url.replace(new URL(API).origin, base);
    const answer = await real(to, { ...init, headers });
    const { id } = (await answer.clone().json()) as { id?: unknown };
    calls.push({ key: headers.get("Idempotency-Key"), id });
    if (!loseNext) return answer;
    loseNext = false;
    throw new TypeError("The line broke after the API answered.");
  };

const words = (seen: unknown) =>
  (typeof seen === "string" ? seen : JSON.stringify(seen))
    .replaceAll(key || "(key)", "(key)")
    .replace(/\s+/g, " ");
let red = 0;
const line = (good: boolean, what: string, seen: unknown) => {
  if (!good) red += 1;
  console.log(
    `${good ? "green" : "RED  "}  ${what}: ${words(seen)}`.slice(0, 300),
  );
};
let left = 0;
const notRun = (what: string, why: string) => {
  left += 1;
  console.log(`not run  ${what}: ${why}`);
};
const NO_RIGHT = { insufficient_scope: "the key lacks a right" };
/** `unless` names the rules of the API that say something of this key or environment, and nothing of the component. */
const hold = async (
  what: string,
  work: () => Promise<unknown>,
  unless: Record<string, string> = NO_RIGHT,
) => {
  try {
    line(true, what, await work());
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    const why = Object.entries(unless).find(([rule]) =>
      said.includes(rule),
    )?.[1];
    if (why) notRun(what, why);
    else line(false, what, said);
  }
};
const must = (yes: unknown, seen: unknown) => {
  if (!yes) throw new Error(words(seen));
};

/** Why nothing may be sent, or null. */
const whyNot = async (): Promise<string | null> => {
  if (!key || !URL.canParse(api))
    return "Set GALANTIS_TEST_KEY to a sandbox key, and GALANTIS_TEST_API to the address of a test environment.";
  const { hostname, origin } = new URL(api);
  if (
    /(^|\.)galantis\.com$/.test(hostname) &&
    !/(^|-|\.)(dev|staging)\./.test(hostname)
  )
    return "This is the address of production. Name a test environment.";
  const answer = await real(`${origin}/api/v1/auth/credential`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    redirect: "error",
  });
  const { environment, error } = (await answer.json()) as {
    environment?: string;
    error?: { message?: string };
  };
  if (!answer.ok) return `${answer.status} ${error?.message ?? ""}`;
  return environment === "sandbox"
    ? null
    : `This is a ${environment} key, and this check sends with a sandbox key alone.`;
};

test("the component against the real API", async () => {
  const why = await whyNot().catch((error: Error) => `No answer: ${error}`);
  if (why) line(false, "connect", `${why} Nothing was sent.`);
  expect(why === null, "nothing was sent").toBe(true);

  vi.stubEnv("GALANTIS_API_KEY", key);
  vi.stubGlobal("fetch", lead(new URL(api).origin));
  vi.spyOn(console, "error").mockReturnValue();
  const t = convexTest(schema, import.meta.glob("../example/convex/**/*.*s"));
  component.register(t);

  const send = (to: string, more: Partial<Email> = {}) =>
    t.run((ctx) =>
      galantis.sendEmail(ctx, {
        to,
        subject: `Convex live check ${stamp}`,
        text: "A check of the Convex component.",
        category: "transactional",
        ...more,
      }),
    );
  const read = (id: string) => t.run((ctx) => galantis.get(ctx, id));
  /** Reads it as an app does, until the component has an answer of the API. */
  const settled = async (id: string): Promise<Message> => {
    const since = Date.now();
    for (;;) {
      const seen = await read(id);
      if (seen && seen.status !== "waiting") return seen;
      if (Date.now() - since > 40_000)
        throw new Error(`After 40 seconds it is ${words(seen)}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const queued = async (id: string) => {
    const seen = await settled(id);
    must(seen.status === "queued" && seen.messageId, seen);
    return seen;
  };

  const first = { idempotencyKey: `${stamp}-first` };
  let id = "";
  await hold(
    "an email waits in the table, and is then queued",
    async () => {
      id = await send("delivered@test.galantisemail.com", first);
      const waiting = await read(id);
      must(waiting?.status === "waiting", waiting);
      const { status, messageId, attempts } = await queued(id);
      return `${status}, ${messageId}, ${attempts} call`;
    },
    // A key that may not send proves nothing, so here every refusal is red.
    {},
  );
  await hold("the same email again is the same one, and no call", async () => {
    const before = calls.length;
    const again = await send("delivered@test.galantisemail.com", first);
    must(again === id, `a second message ${again}`);
    must((await queued(again)).attempts === 1, "it was sent again");
    must(calls.length === before, `${calls.length - before} calls more`);
    return again;
  });
  await hold(
    "an answer that is lost: asked again under the same key, and one message",
    async () => {
      const before = calls.length;
      loseNext = true;
      const seen = await queued(await send("delivered@test.galantisemail.com"));
      const [lost, second, ...more] = calls.slice(before);
      must(lost && second && !more.length, calls.slice(before));
      must(lost!.key === second!.key, "another key");
      must(lost!.id === second!.id, `two messages: ${lost!.id}, ${second!.id}`);
      must(seen.messageId === lost!.id, seen);
      return `${seen.messageId}, ${seen.attempts} calls`;
    },
  );
  await hold("html, a reply address and a tag", async () => {
    const { messageId } = await queued(
      await send("delivered@test.galantisemail.com", {
        html: "<p>A check of the Convex component.</p>",
        reply_to: "shop@example.com",
        tags: [{ name: "check", value: stamp }],
      }),
    );
    return messageId;
  });
  await hold(
    "a header of your own",
    async () => {
      const seen = await queued(
        await send("delivered@test.galantisemail.com", {
          headers: { "X-Live-Check": stamp },
        }),
      );
      return seen.messageId;
    },
    // A mail service that does not say which headers it keeps: each one is refused.
    { ...NO_RIGHT, header_not_allowed: "this environment keeps no headers" },
  );
  await hold("a suppressed address is refused, with the reason", async () => {
    const seen = await settled(await send("suppressed@test.galantisemail.com"));
    must(seen.status === "refused", seen);
    must(seen.reason?.code === "recipient_suppressed", seen.reason);
    must(seen.reason?.fix, "it does not say what to do");
    return seen.reason;
  });
  await hold("a WhatsApp template", async () => {
    const seen = await queued(
      await t.run((ctx) =>
        galantis.sendWhatsAppTemplate(ctx, {
          to: "wa:delivered",
          template: { name: "sandbox_order_update", language: "en" },
          category: "transactional",
          variables: { "send.order_number": "1001" },
        }),
      ),
    );
    return seen.messageId;
  });
  await hold(
    "a field the API does not take is a failure in words",
    async () => {
      const strange = { no_such_field: true } as Partial<Email>;
      const seen = await settled(
        await send("delivered@test.galantisemail.com", strange),
      );
      must(seen.status === "failed" && seen.attempts === 1, seen);
      must(seen.reason?.code && seen.reason.message, seen.reason);
      return seen.reason;
    },
  );
  await hold("no call to another address", async () => {
    must(strangers.length === 0, strangers);
    return `${calls.length} calls, all to the API`;
  });

  console.log(
    red
      ? `${red} red`
      : `${left ? `None red, ${left} not run` : "All green"}. Not in here: Convex itself, that an email arrived or bounced (the component hears that from a webhook alone), and a signed event.`,
  );
  expect(red, "red checks").toBe(0);
});
