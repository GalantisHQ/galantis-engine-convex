import { describe, expect, test } from "vitest";
import { isSigned } from "./signature.js";

/*
 * The vectors and the refusals of the Node package of Galantis Engine, word for word: one delivery
 * signed with `openssl dgst -sha256 -hmac`, whose body does not survive being parsed and written.
 */
const SENT = 1790056800;
const DELIVERY = "018f7a2c-5f3b-7c21-9a44-6d2f0f1a77c1";
const SECRET = "a-secret-nobody-else-holds";
const SIGNED =
  "b4acf264ab4c6f577e42db2bcc1c103fe4395966637e95a7c89521ff7891710e";
const OLD_SECRET = "the-secret-that-is-being-replaced";
const SIGNED_WITH_OLD =
  "6873bc41c2e7eea968e6fedfa828efcfc5b9c82ef738638487a24146cf7ac038";
const BODY = String.raw`{
    "id": "018f7a2c-0000-7c21-9a44-6d2f0f1a77c1",
    "event": "commerce.checkout.abandoned",
    "version": 1,
    "occurred_at": "2026-09-22T05:00:00Z",
    "data": {
        "recovery_url": "https:\/\/shop.example\/checkouts\/1?key=a",
        "customer_name": "Müller İstanbul",
        "total_amount": 1.10
    }
}`;
const SIGNATURE = `t=${SENT},v1=${SIGNED}`;

const headersOf = (
  signature: string,
  delivery = DELIVERY,
): Record<string, string> => ({
  "galantis-signature": signature,
  "galantis-delivery-id": delivery,
});

/** Checks a delivery as the webhook gets it, so many seconds after it was sent. */
const check = (
  seconds: number,
  body: string,
  given: Record<string, string>,
  secret: string,
) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(given))
    headers.append(name, value);
  return isSigned(
    {
      body: new TextEncoder().encode(body).buffer,
      signature: headers.get("Galantis-Signature") ?? "",
      delivery: headers.get("Galantis-Delivery-Id") ?? "",
    },
    secret,
    (SENT + seconds) * 1000,
  );
};

describe("a delivery of ours", () => {
  test("is taken until five minutes lie between the two clocks", async () => {
    for (const seconds of [-300, 2, 300])
      expect(await check(seconds, BODY, headersOf(SIGNATURE), SECRET)).toBe(
        true,
      );
  });
  test("is taken with either secret while one replaces the other", async () => {
    const both = headersOf(`t=${SENT},v1=${SIGNED},v1=${SIGNED_WITH_OLD}`);
    const turned = headersOf(`t=${SENT}, v1=${SIGNED_WITH_OLD}, v1=${SIGNED}`);
    for (const headers of [both, turned])
      for (const secret of [SECRET, OLD_SECRET])
        expect(await check(2, BODY, headers, secret)).toBe(true);
  });
});

test.each<[string, ...Parameters<typeof check>]>([
  [
    "one byte of the body differs",
    2,
    BODY.replace("1.10", "1.11"),
    headersOf(SIGNATURE),
    SECRET,
  ],
  [
    "the body was parsed and written again",
    2,
    JSON.stringify(JSON.parse(BODY)),
    headersOf(SIGNATURE),
    SECRET,
  ],
  [
    "it has the id of another delivery",
    2,
    BODY,
    headersOf(SIGNATURE, "018f7a2c-5f3b-7c21-9a44-000000000000"),
    SECRET,
  ],
  ["another secret signed it", 2, BODY, headersOf(SIGNATURE), OLD_SECRET],
  [
    "another time was written before the signature",
    2,
    BODY,
    headersOf(`t=${SENT + 1},v1=${SIGNED}`),
    SECRET,
  ],
  [
    "the signature is cut short",
    2,
    BODY,
    headersOf(SIGNATURE.slice(0, -2)),
    SECRET,
  ],
  [
    "the signature has more behind it",
    2,
    BODY,
    headersOf(`${SIGNATURE}00`),
    SECRET,
  ],
  [
    "the signature is of a kind we do not know",
    2,
    BODY,
    headersOf(SIGNATURE.replace("v1", "v2")),
    SECRET,
  ],
  ["the signature is empty", 2, BODY, headersOf(`t=${SENT},v1=`), SECRET],
  ["it names no time", 2, BODY, headersOf(`v1=${SIGNED}`), SECRET],
  ["it names two times", 2, BODY, headersOf(`t=${SENT},${SIGNATURE}`), SECRET],
  ["its time is no number", 2, BODY, headersOf(`t=soon,v1=${SIGNED}`), SECRET],
  [
    "it has no signature",
    2,
    BODY,
    { "galantis-delivery-id": DELIVERY },
    SECRET,
  ],
  ["it has no id", 2, BODY, { "galantis-signature": SIGNATURE }, SECRET],
  [
    "it has a header twice",
    2,
    BODY,
    { ...headersOf(SIGNATURE), "Galantis-Signature": SIGNATURE },
    SECRET,
  ],
  ["it is older than five minutes", 301, BODY, headersOf(SIGNATURE), SECRET],
  [
    "it is ahead by more than five minutes",
    -301,
    BODY,
    headersOf(SIGNATURE),
    SECRET,
  ],
  ["there is no secret", 2, BODY, headersOf(SIGNATURE), ""],
])("is refused: %s", async (_, ...given) => {
  expect(await check(...given)).toBe(false);
});
