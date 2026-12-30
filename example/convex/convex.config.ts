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
