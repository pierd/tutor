import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { normalizeEmail } from "./lib/accounts";

// One-off: lowercases the email of every account and of its password login,
// which sign-in now looks up in lowercase. Accounts whose lowercase email
// another account already has are left alone and logged.
// Run: npx convex run migrations:lowercaseEmails (add --prod).
export const lowercaseEmails = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("users").paginate({ cursor: cursor ?? null, numItems: 100 });
    let changed = 0;
    const skipped: string[] = [];
    for (const user of page.page) {
      if (user.email === undefined) continue;
      const email = normalizeEmail(user.email);
      const logins = await ctx.db
        .query("authAccounts")
        .withIndex("userIdAndProvider", (q) => q.eq("userId", user._id).eq("provider", "password"))
        .take(10);
      const stale = logins.filter((login) => login.providerAccountId !== normalizeEmail(login.providerAccountId));
      if (email === user.email && stale.length === 0) continue;

      const sameEmail = await ctx.db
        .query("users")
        .withIndex("email", (q) => q.eq("email", email))
        .take(2);
      const sameLogin = await ctx.db
        .query("authAccounts")
        .withIndex("providerAndAccountId", (q) => q.eq("provider", "password").eq("providerAccountId", email))
        .take(2);
      if (sameEmail.some((u) => u._id !== user._id) || sameLogin.some((a) => a.userId !== user._id)) {
        skipped.push(user._id);
        continue;
      }
      if (email !== user.email) await ctx.db.patch("users", user._id, { email });
      for (const login of stale) {
        await ctx.db.patch("authAccounts", login._id, { providerAccountId: normalizeEmail(login.providerAccountId) });
      }
      changed++;
    }
    console.log(`lowercaseEmails: changed ${changed}, skipped ${skipped.length}`, skipped);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.migrations.lowercaseEmails, { cursor: page.continueCursor });
    }
    return { changed, skipped, done: page.isDone };
  },
});
