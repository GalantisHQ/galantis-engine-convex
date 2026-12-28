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
