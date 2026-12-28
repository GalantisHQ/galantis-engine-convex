/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    messages: {
      cleanUp: FunctionReference<
        "mutation",
        "internal",
        { days: number },
        null,
        Name
      >;
      get: FunctionReference<
        "query",
        "internal",
        { id: string },
        null | {
          attempts: number;
          channel: "email" | "whatsapp";
          createdAt: number;
          id: string;
          messageId: string | null;
          reason: {
            code: string;
            docsUrl: string | null;
            fix: string | null;
            message: string | null;
          } | null;
          status:
            | "waiting"
            | "queued"
            | "sent"
            | "delivered"
            | "read"
            | "failed"
            | "refused"
            | "bounced"
            | "complained";
          subject: string;
          to: string;
          updatedAt: number;
        },
        Name
      >;
      send: FunctionReference<
        "mutation",
        "internal",
        {
          body: string;
          channel: "email" | "whatsapp";
          key?: string;
          subject: string;
          to: string;
        },
        string,
        Name
      >;
    };
    webhooks: {
      receive: FunctionReference<
        "action",
        "internal",
        { body: ArrayBuffer; delivery: string; signature: string },
        number,
        Name
      >;
    };
  };
