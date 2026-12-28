import { defineComponent } from "convex/server";
import { v } from "convex/values";

const component = defineComponent("galantis", {
  env: {
    /** The API key of your project in Galantis Engine. */
    GALANTIS_API_KEY: v.string(),
    /** The secret of the webhook endpoint. Without it, no webhook is taken. */
    GALANTIS_WEBHOOK_SECRET: v.optional(v.string()),
    /** The address of the API. Leave it out, unless you test against a stand-in of your own. */
    GALANTIS_API_URL: v.optional(v.string()),
  },
});

export default component;
