[![Galantis Engine for Convex](https://raw.githubusercontent.com/GalantisHQ/galantis-engine-convex/main/.github/cover.png)](https://www.galantis.com/engine/convex)

# Galantis Engine for Convex

[![npm version](https://img.shields.io/npm/v/@galantis/engine-convex?label=npm&color=143cff)](https://www.npmjs.com/package/@galantis/engine-convex) [![License: MIT](https://img.shields.io/badge/license-MIT-143cff)](LICENSE)

[Guide for Convex](https://www.galantis.com/engine/convex) · [Documentation](https://www.galantis.com/engine/docs) · [Get an API key](https://console.engine.galantis.com/sign-up)

<!-- START: Include on https://convex.dev/components -->

Send email from a Convex mutation, and show in your app how far each one is.
WhatsApp templates go the same road.

- **With your data**: the email is written in the transaction of your mutation.
  If the mutation fails, nothing goes out.
- **Sent once**: a failure is tried again with a growing wait, each time with
  the same `Idempotency-Key`.
- **Live**: the status is a query. Your page goes from `waiting` to `delivered`
  without a refresh.
- **A refusal says why**: it is a status with a reason and what to do, and it
  isn't tried again.

## Installation

```sh
npm install @galantis/engine-convex
```

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import { v } from "convex/values";
import galantis from "@galantis/engine-convex/convex.config.js";

const app = defineApp({
  env: {
    GALANTIS_API_KEY: v.string(),
    GALANTIS_WEBHOOK_SECRET: v.optional(v.string()),
  },
});

app.use(galantis, {
  env: {
    GALANTIS_API_KEY: app.env.GALANTIS_API_KEY,
    GALANTIS_WEBHOOK_SECRET: app.env.GALANTIS_WEBHOOK_SECRET,
  },
});

export default app;
```

Make an API key in your project on
[Galantis Engine](https://www.galantis.com/engine), and set it:

```sh
npx convex env set GALANTIS_API_KEY <your key>
```

## Send an email

```ts
// convex/galantis.ts
import { Galantis } from "@galantis/engine-convex";
import { components } from "./_generated/api";

export const galantis = new Galantis(components.galantis, {
  from: "Your Shop <hello@news.yourshop.com>",
});
```

```ts
// in a mutation
const email = await galantis.sendEmail(ctx, {
  to: "delivered@test.galantisemail.com",
  category: "transactional",
  subject: "Your order 1001 is packed",
  text: "Your order 1001 leaves today.",
  idempotencyKey: "order-1001-packed",
});
await ctx.db.insert("orders", { number: "1001", email });
```

`delivered@test.galantisemail.com` is a test address: it reaches nobody and
answers "delivered". An email also takes `html`, `reply_to`, `headers` and
`tags`.

An action can send too, with the same call. There the email stands by itself: it
goes out even if the action fails after it.

`category` says what the message is for: `transactional` for an order or an
appointment, `authentication` for a sign-in code, `marketing` for everything
else. A production key sends nothing without it.

With an `idempotencyKey` of your own, the same command twice sends one email and
gives the same id. Put the id of the order or the person in it. That also holds
for an email that ended as `failed` or `refused`: take away the cause, then send
it with a new `idempotencyKey`.

## Show the status

```ts
export const status = query({
  args: { email: v.string() },
  handler: async (ctx, { email }) => await galantis.get(ctx, email),
});
```

Check first that the person who asks may see it. An id that we don't know gives
`null`.

| Status                      | What it says                                         |
| --------------------------- | ---------------------------------------------------- |
| `waiting`                   | In your database, on its way to the API              |
| `queued`                    | The API took it                                      |
| `sent`, `delivered`, `read` | As the webhook says                                  |
| `failed`                    | It could not be sent                                 |
| `refused`                   | A rule or a setting stopped it, and nothing was sent |
| `bounced`                   | The address did not take it                          |
| `complained`                | The person marked it as spam                         |

With `failed`, `refused`, `bounced` and `complained`, `reason` holds a `code`,
and a `fix` that says what to do. That is for you, not for your customer: with a
wrong key it names the key. The log of your deployment names each `failed` email
that the API did not take.

A `waiting` email can have a `reason` too: why the last attempt did not go
through. It is tried again by itself, so its `fix` is `null`: don't send it
again.

## Take the webhook

```ts
// convex/http.ts
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { galantis } from "./galantis";

const http = httpRouter();

http.route({
  path: "/galantis",
  method: "POST",
  handler: httpAction((ctx, request) => galantis.handleWebhook(ctx, request)),
});

export default http;
```

Make a webhook endpoint in your project for
`https://<your deployment>.convex.site/galantis`, with the events
`message.sent`, `message.delivered`, `message.read`, `message.failed`,
`message.refused`, `message.bounced` and `message.complained`. Set its secret:

```sh
npx convex env set GALANTIS_WEBHOOK_SECRET <the secret>
```

The component checks the signature over the raw body and refuses one that is
older than five minutes. An event may come twice or out of order: a status never
goes back. One thing can follow a `bounced`: with the code `transient` the email
came back for now, and can still become `delivered`.

A deployment that runs on your own machine has no address that we can reach.
There a status stays at `queued`.

## Remove old messages

The text of an email leaves your database as soon as the API has answered. The
rest of the row stays until you remove it:

```ts
// convex/crons.ts
import { cronJobs } from "convex/server";
import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

// A cron starts a function of the app, so this one passes it on to the component.
export const removeOldMessages = internalMutation({
  args: {},
  handler: async (ctx) => {
    await ctx.runMutation(components.galantis.messages.cleanUp, { days: 30 });
  },
});

const crons = cronJobs();

crons.interval(
  "remove old messages",
  { hours: 24 },
  internal.crons.removeOldMessages,
);

export default crons;
```

## Send a WhatsApp template

```ts
await galantis.sendWhatsAppTemplate(ctx, {
  to: "+32470123456",
  template: { name: "order_packed", language: "en" },
  category: "transactional",
  variables: { "send.first_name": "Ada" },
});
```

## Test your app

```ts
import component from "@galantis/engine-convex/test";

const t = convexTest(schema, modules);
component.register(t);
```

Without a `GALANTIS_API_KEY` in the environment of the test nothing is called,
and each email ends as `failed`. To test what comes after it, set one and put a
stand-in in the place of `fetch`.

Questions: [support@galantis.com](mailto:support@galantis.com)

<!-- END: Include on https://convex.dev/components -->

## The example

[`example/`](./example) makes an order and its email in one mutation, and shows
the status live. `npm install`, `npm run dev`, set the two variables, then
`npm run dev:frontend`.

## Documentation and help

- [Galantis Engine for Convex](https://www.galantis.com/engine/convex): how it works, with examples
- [Documentation](https://www.galantis.com/engine/docs) and [every error with its fix](https://www.galantis.com/engine/messaging/errors)
- For AI assistants and coding agents: [llms.txt](https://www.galantis.com/engine/llms.txt). Every page of the documentation is also there as Markdown: add `.md` to its address
- Questions: support@galantis.com, or [an issue on GitHub](https://github.com/GalantisHQ/galantis-engine-convex/issues)

## License

[MIT](LICENSE). Galantis is a trade name of DigiFist BV, Antwerp, Belgium. Convex is a trademark of its owner. This component is made by Galantis, not by Convex. Some build files and the frame of the example come from the component template of Convex, see [NOTICE](./NOTICE).
