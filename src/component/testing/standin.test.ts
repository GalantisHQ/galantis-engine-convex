import { Validator } from "@cfworker/json-schema";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { version } from "../../../package.json";
import contract from "./contract.json" with { type: "json" };

/*
 * A stand-in for the API in the place of `fetch`. It holds each request, each answer it gives and
 * each event it signs against `contract.json`, a cut of the API's own description. Its faults are
 * kept and make the test red: the component would take a thrown one for a lost connection.
 */
export const KEY = "test-key";
export const SECRET = "whsec_test";
export const ID = "0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5a";

type Call = { body: any; raw: string; key: string; at: number };
type Answer = { status: number; body?: unknown; headers?: HeadersInit };

export const calls: Call[] = [];
const faults: string[] = [];
let answers: ((call: Call) => Answer | "lost" | "silent")[] = [];

/** What the API answers, in turn. The last answer stays. */
export const answer = (...given: typeof answers) => void (answers = given);

const fits = (what: string, schema: object, value: unknown) => {
  const { valid, errors } = new Validator(
    { ...schema, $defs: contract.$defs } as any,
    "2020-12",
  ).validate(value);
  if (!valid) faults.push(`${what}: ${errors.map((e) => e.error).join(" ")}`);
};

const api = async (url: string, init: RequestInit): Promise<Response> => {
  const operation = contract.operations.sendMessage;
  const headers = new Headers(init.headers);
  const key = headers.get("Idempotency-Key") ?? "";
  if (url !== `https://api.engine.galantis.com/api/v1${operation.path}`)
    faults.push(`Another address: ${url}`);
  if (init.method !== operation.method) faults.push(`Method ${init.method}`);
  // The `fetch` of Convex takes no line end in a header. `Headers` would take it away here.
  const { Authorization } = init.headers as Record<string, string>;
  if (Authorization !== `Bearer ${KEY}`) faults.push("No key");
  if (headers.get("Galantis-Client") !== `convex/${version}`)
    faults.push(`Galantis-Client ${headers.get("Galantis-Client")}`);
  if (!/^[\x21-\x7e]{8,128}$/.test(key)) faults.push(`Idempotency-Key ${key}`);
  const raw = String(init.body);
  const call = { raw, body: JSON.parse(raw), key, at: Date.now() };
  fits("The request", operation.body, call.body);
  calls.push(call);
  const given = (answers.length > 1 ? answers.shift() : answers[0])?.(call);
  if (given === "lost") throw new TypeError("connection reset");
  if (given === "silent") return await new Promise(() => {});
  if (!given) throw (faults.push("The test gives no answer"), new Error());
  const { status, body, headers: more } = given;
  if (status === 202) fits("The answer", operation.responses["202"], body);
  else if (body !== undefined)
    fits(`The answer ${status}`, (contract.$defs as any)[contract.error], body);
  return new Response(body === undefined ? "<html>" : JSON.stringify(body), {
    status,
    headers: more,
  });
};

export const queued = (more: object = {}): Answer => ({
  status: 202,
  body: {
    id: ID,
    status: "queued",
    channel: "email",
    channel_account_id: null,
    channel_choice: { picked: "email", reason: "named", skipped: [] },
    decision: {
      ...{ admitted: true, gate: null, reason: null, fix: null },
      ...{ docs_url: null, plan_url: null, country: null },
    },
    idempotency: {
      ...{ applied: true, honoured_until: "2026-12-27T10:00:00Z", fix: null },
    },
    magic_recipient: null,
    content_item_version: null,
    ...more,
  },
});

export const DOCS = "https://www.galantis.com/engine/messaging/errors";
export const error = (
  status: number,
  code: string,
  fix: string,
  { headers = {}, details = [] as object[] } = {},
): Answer => ({
  status,
  headers,
  body: {
    error: {
      ...{ code, message: "Said by the API.", retryable: status >= 429 },
      ...{ documentation_key: `errors.${code}`, fix, docs_url: DOCS },
      ...{ plan_url: null, details },
    },
  },
});

/** A webhook, signed as the API signs it. */
export const webhook = async (
  event: string,
  data: object,
  { version = 1, secret = SECRET } = {},
): Promise<RequestInit> => {
  const body = {
    ...{ id: crypto.randomUUID(), event, version },
    ...{ occurred_at: "2026-12-26T10:00:04Z", data },
  };
  const schema = (contract.events as any)[`${event}.v${version}`];
  if (schema) fits(event, schema, body);
  const raw = JSON.stringify(body);
  const time = Math.floor(Date.now() / 1000);
  const text = new TextEncoder();
  const hmac = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey(
    ...(["raw", text.encode(secret), hmac, false, ["sign"]] as const),
  );
  const hash = await crypto.subtle.sign(
    ...(["HMAC", key, text.encode(`${time}.${body.id}.${raw}`)] as const),
  );
  const hex = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    method: "POST",
    body: raw,
    headers: {
      "Galantis-Signature": `t=${time},v1=${hex}`,
      "Galantis-Delivery-Id": body.id,
    },
  };
};

export const channel = "email";
export const at = "2026-12-26T10:00:03Z";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", api);
  vi.stubEnv("GALANTIS_API_KEY", KEY);
  vi.stubEnv("GALANTIS_WEBHOOK_SECRET", SECRET);
  calls.length = 0;
  answer(() => queued());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(faults.splice(0)).toEqual([]);
});

test("the stand-in sees what is outside the contract", () => {
  fits("a", contract.operations.sendMessage.body, { to: "a", colour: "red" });
  fits("b", contract.events["message.delivered.v2"], {});
  expect(faults.splice(0)).toHaveLength(2);
});
