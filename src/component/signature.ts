/** How many seconds may lie between the signature and now. */
const TOLERANCE = 300;

/** What came in with a webhook. `body` is the raw body: written again, it has other bytes. */
export type Delivery = {
  body: ArrayBuffer;
  /** The header `Galantis-Signature`: `t=<seconds>,v1=<hex>`. */
  signature: string;
  /** The header `Galantis-Delivery-Id`. */
  delivery: string;
};

/**
 * Whether Galantis Engine sent this: a `v1` is the HMAC-SHA256 of `<t>.<delivery id>.<raw body>`
 * with the secret of the endpoint. While a new secret replaces an old one there are two, and one
 * that fits is enough.
 */
export async function isSigned(
  { body, signature, delivery }: Delivery,
  secret: string,
  now: number,
): Promise<boolean> {
  const parts = signature.split(",").map((part) => part.trim());
  const times = parts.filter((part) => part.startsWith("t="));
  const signatures = parts.filter((part) => /^v1=[0-9a-f]{64}$/.test(part));
  const time = times[0]?.slice(2) ?? "";
  if (times.length !== 1 || !/^\d{1,12}$/.test(time)) return false;
  if (signatures.length === 0 || delivery === "" || secret === "") return false;
  if (Math.abs(Math.floor(now / 1000) - Number(time)) > TOLERANCE) return false;

  const text = new TextEncoder();
  const head = text.encode(`${time}.${delivery}.`);
  const signed = new Uint8Array(head.length + body.byteLength);
  signed.set(head);
  signed.set(new Uint8Array(body), head.length);
  const key = await crypto.subtle.importKey(
    "raw",
    text.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const hash = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  const expected = Array.from(hash, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  // Every signature, and every letter of each: the time it takes says nothing about what would fit.
  return signatures.filter((one) => equal(one.slice(3), expected)).length > 0;
}

function equal(given: string, expected: string): boolean {
  let differs = given.length ^ expected.length;
  for (let at = 0; at < expected.length; at += 1)
    differs |= given.charCodeAt(at) ^ expected.charCodeAt(at);
  return differs === 0;
}
