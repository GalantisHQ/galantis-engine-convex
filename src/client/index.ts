import type {
  FunctionReturnType,
  GenericActionCtx,
  GenericDataModel,
} from "convex/server";
import type { ComponentApi } from "../component/_generated/component.js";

/** The id of a message in this component. Keep it in a table of yours, as a `v.string()`. */
export type MessageId = string;

/** A message as the component knows it. */
export type Message = NonNullable<
  FunctionReturnType<ComponentApi["messages"]["get"]>
>;

export type MessageStatus = Message["status"];

type Sending = {
  /**
   * Names this message, such as `order-1001-packed`. The same name again gives the id of the first
   * message, and nothing more is sent.
   */
  idempotencyKey?: string;
};

/**
 * What a message is for. `transactional`: the person needs it for something they did, such as an
 * order. `authentication`: a sign-in code. `marketing`: everything else. A production key sends
 * nothing without it.
 */
export type Category = "transactional" | "authentication" | "marketing";

/** The names are those of the API. */
export type Email = Sending & {
  /** One address. */
  to: string;
  category: Category;
  /** `Your Shop <hello@news.yourshop.com>`, on a domain of your project. */
  from?: string;
  subject: string;
  text?: string;
  html?: string;
  reply_to?: string;
  headers?: Record<string, string>;
  tags?: { name: string; value: string }[];
};

export type WhatsAppTemplate = Sending & {
  /** A phone number with its country, such as `+32470123456`. */
  to: string;
  /** An approved template of your project. */
  template: { name: string; language: string };
  /** The category that the template has: `transactional` for an order or an appointment. */
  category: Exclude<Category, "authentication">;
  /** The values of the template, as `{ "send.first_name": "Ada" }`. */
  variables?: Record<`send.${string}`, string>;
};

/** Sends email and WhatsApp from Convex through Galantis Engine. */
export class Galantis {
  constructor(
    public component: ComponentApi,
    private options: { from?: string } = {},
  ) {}

  /**
   * Sends an email. In a mutation it goes out only when the mutation goes through, and the id is
   * there at once.
   */
  async sendEmail(ctx: MutationCtx, email: Email): Promise<MessageId> {
    const { idempotencyKey, ...fields } = email;
    if (!fields.text && !fields.html)
      throw new Error("Give the email a `text`, an `html` or both.");
    const from = fields.from ?? this.options.from;
    return await ctx.runMutation(this.component.messages.send, {
      channel: "email",
      to: fields.to,
      subject: fields.subject,
      body: JSON.stringify({ channel: "email", ...fields, from }),
      ...(idempotencyKey === undefined ? {} : { key: idempotencyKey }),
    });
  }

  /** Sends a WhatsApp template, by the same road as an email. */
  async sendWhatsAppTemplate(
    ctx: MutationCtx,
    message: WhatsAppTemplate,
  ): Promise<MessageId> {
    const { idempotencyKey, ...fields } = message;
    return await ctx.runMutation(this.component.messages.send, {
      channel: "whatsapp",
      to: fields.to,
      subject: fields.template.name,
      body: JSON.stringify({ channel: "whatsapp", ...fields }),
      ...(idempotencyKey === undefined ? {} : { key: idempotencyKey }),
    });
  }

  /** How far a message is, or null when there is none with this id. Use it in a query to show it live. */
  async get(ctx: QueryCtx, id: MessageId): Promise<Message | null> {
    return await ctx.runQuery(this.component.messages.get, { id });
  }

  /** Answers a webhook of Galantis Engine. Mount it in `convex/http.ts`. */
  async handleWebhook(ctx: ActionCtx, request: Request): Promise<Response> {
    const status = await ctx.runAction(this.component.webhooks.receive, {
      body: await request.arrayBuffer(),
      signature: request.headers.get("Galantis-Signature") ?? "",
      delivery: request.headers.get("Galantis-Delivery-Id") ?? "",
    });
    return new Response(null, { status });
  }
}

// An action can do both too, and its functions take the least.
type QueryCtx = Pick<GenericActionCtx<GenericDataModel>, "runQuery">;
type MutationCtx = Pick<GenericActionCtx<GenericDataModel>, "runMutation">;
type ActionCtx = Pick<GenericActionCtx<GenericDataModel>, "runAction">;
