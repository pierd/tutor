import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";

// Replaces Convex Auth's default user creation so a Google sign-in can join
// an existing account. Password sign-ups never verify their email, so the
// default (link only to a user whose email is verified) would give everyone
// who later uses Google a second, empty account.
//
// Linking needs the email to be verified by Google. If the account it joins
// has an unverified email, its password is removed and its sessions end:
// otherwise someone who signed up with another person's email first would
// keep a way into the account that person now uses.
//
// With this callback Convex Auth no longer calls afterUserCreatedOrUpdated,
// so new-user side effects (the wishlist email) live in `newUser` below.

// Emails are stored and compared in lowercase: people type their address in
// any case, and Google sends it in lowercase.
export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export type AuthUserArgs = {
  existingUserId: Id<"users"> | null;
  type: string;
  provider: { id: string };
  profile: Record<string, unknown> & { email?: string; emailVerified?: boolean };
};

export async function createOrUpdateUser(ctx: MutationCtx, args: AuthUserArgs): Promise<Id<"users">> {
  const { existingUserId, provider, profile } = args;
  const email = typeof profile.email === "string" ? normalizeEmail(profile.email) : undefined;

  if (provider.id === "google") {
    const fields = googleFields(profile);
    if (existingUserId !== null) {
      await ctx.db.patch("users", existingUserId, fields);
      return existingUserId;
    }
    if (email !== undefined && profile.emailVerified === true) {
      const matches = await usersWithEmail(ctx, email);
      if (matches.length === 1) {
        const user = matches[0];
        if (user.emailVerificationTime === undefined) await endPasswordAccess(ctx, user._id);
        await ctx.db.patch("users", user._id, { ...fields, emailVerificationTime: Date.now() });
        return user._id;
      }
    }
    return await newUser(ctx, {
      ...fields,
      ...(profile.emailVerified === true ? { emailVerificationTime: Date.now() } : {}),
    });
  }

  if (existingUserId !== null) return existingUserId;

  // A new password account. One per email: if the email is already taken
  // (for example by a Google sign-in), refuse instead of making a second user.
  if (email !== undefined && (await usersWithEmail(ctx, email)).length > 0) {
    throw new Error("An account with this email already exists");
  }
  return await newUser(ctx, { email });
}

// A new account lands on the wishlist: let the owner know by email.
async function newUser(
  ctx: MutationCtx,
  fields: { email?: string; name?: string; image?: string; emailVerificationTime?: number },
) {
  const userId = await ctx.db.insert("users", fields);
  await ctx.scheduler.runAfter(0, internal.notifications.wishlistSignup, { email: fields.email ?? null });
  return userId;
}

function googleFields(profile: AuthUserArgs["profile"]) {
  const pick = (key: string) => (typeof profile[key] === "string" ? (profile[key] as string) : undefined);
  const email = pick("email");
  return { name: pick("name"), image: pick("image"), email: email && normalizeEmail(email) };
}

async function usersWithEmail(ctx: MutationCtx, email: string) {
  return await ctx.db
    .query("users")
    .withIndex("email", (q) => q.eq("email", email))
    .take(2);
}

// Removes the user's password and signs out every session.
async function endPasswordAccess(ctx: MutationCtx, userId: Id<"users">) {
  const accounts = await ctx.db
    .query("authAccounts")
    .withIndex("userIdAndProvider", (q) => q.eq("userId", userId).eq("provider", "password"))
    .take(10);
  for (const account of accounts) {
    const codes = await ctx.db
      .query("authVerificationCodes")
      .withIndex("accountId", (q) => q.eq("accountId", account._id))
      .take(100);
    for (const code of codes) await ctx.db.delete("authVerificationCodes", code._id);
    await ctx.db.delete("authAccounts", account._id);
  }
  const sessions = await ctx.db
    .query("authSessions")
    .withIndex("userId", (q) => q.eq("userId", userId))
    .take(500);
  for (const session of sessions) {
    const tokens = await ctx.db
      .query("authRefreshTokens")
      .withIndex("sessionId", (q) => q.eq("sessionId", session._id))
      .take(500);
    for (const token of tokens) await ctx.db.delete("authRefreshTokens", token._id);
    await ctx.db.delete("authSessions", session._id);
  }
}
