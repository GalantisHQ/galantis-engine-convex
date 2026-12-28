import { v } from "convex/values";
import type { Infer } from "convex/values";
import { internal } from "./_generated/api.js";
import { action, env } from "./_generated/server.js";
import { reason, status } from "./schema.js";
import { isSigned } from "./signature.js";

type Status = Infer<typeof status>;

/** The events that say how far a message is. Any other is taken and left. */
const STATUS: Record<string, Status> = {
  "message.sent": "sent",
  "message.delivered": "delivered",
  "message.read": "read",
  "message.failed": "failed",
  "message.refused": "refused",
  "message.bounced": "bounced",
  "message.complained": "complained",
};

/** Takes a webhook of Galantis Engine, and gives the status to answer it with. */
export const receive = action({
  args: { body: v.bytes(), signature: v.string(), delivery: v.string() },
  returns: v.number(),
  handler: async (ctx, delivery): Promise<number> => {
    const secret = env.GALANTIS_WEBHOOK_SECRET?.trim();
    if (!secret) {
      console.warn(
        "`GALANTIS_WEBHOOK_SECRET` is not set: no webhook is taken.",
      );
      // Not a refusal: it is delivered again, and by then the secret can be there.
      return 503;
    }
    if (!(await isSigned(delivery, secret, Date.now()))) {
      console.warn(
        "A webhook was refused: `GALANTIS_WEBHOOK_SECRET` is not that of this endpoint, or the signature is older than five minutes.",
      );
      return 401;
    }

    const { event, data } = JSON.parse(new TextDecoder().decode(delivery.body));
    const status = Object.hasOwn(STATUS, event) ? STATUS[event] : undefined;
    if (status === undefined || typeof data?.message_id !== "string")
      return 200;
    await ctx.runMutation(internal.messages.tell, {
      messageId: data.message_id,
      status,
      reason: reasonOf(status, data),
    });
    return 200;
  },
});

function reasonOf(
  what: Status,
  data: Record<string, any>,
): Infer<typeof reason> | null {
  const why = (code: unknown, message: unknown, fix: string) => ({
    code: String(code ?? what),
    message: typeof message === "string" ? message : null,
    fix,
    docsUrl: null,
  });
  switch (what) {
    case "bounced":
      return why(
        data.bounce,
        null,
        data.bounce === "transient"
          ? "The mail server did not take the email this time, and it can still arrive. Look in the log of your project before you send it again."
          : "The address does not take mail. Ask the person for another one.",
      );
    case "complained":
      return why(
        "complained",
        null,
        "The person marked the email as spam. Do not write to this address again.",
      );
    case "failed":
      return why(
        data.failure?.reason,
        null,
        "Open the message in the log of your project to see each step.",
      );
    case "refused":
      return why(
        data.reason?.code,
        data.reason?.message,
        "Open the message in the log of your project to see what to change.",
      );
    default:
      return null;
  }
}
