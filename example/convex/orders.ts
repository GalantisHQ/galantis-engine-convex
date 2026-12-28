import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { galantis } from "./galantis";

/** Creates an order and its email together: both exist, or neither does. */
export const place = mutation({
  args: { number: v.string() },
  handler: async (ctx, { number }) => {
    const email = await galantis.sendEmail(ctx, {
      // This sandbox address reaches nobody and always ends in "delivered". In your own app,
      // use the address of the signed-in person, never one that the browser sends.
      to: "delivered@test.galantisemail.com",
      category: "transactional",
      subject: `Your order ${number} is packed`,
      text: `Your order ${number} leaves today.`,
      idempotencyKey: `order-${number}-packed`,
    });
    return await ctx.db.insert("orders", { number, email });
  },
});

/** The latest orders, each with the status of its email. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const orders = await ctx.db.query("orders").order("desc").take(10);
    return await Promise.all(
      orders.map(async ({ _id, number, email }) => {
        const message = await galantis.get(ctx, email);
        return {
          id: _id,
          number,
          status: message?.status ?? null,
          // What to do about it. That is for your own people, not for the customer.
          fix: message?.reason?.fix ?? null,
        };
      }),
    );
  },
});
