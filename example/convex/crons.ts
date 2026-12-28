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
