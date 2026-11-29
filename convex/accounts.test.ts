/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createOrUpdateUser } from "./lib/accounts";

const modules = import.meta.glob("./**/*.ts");

const google = (profile: Record<string, unknown>, existingUserId: Id<"users"> | null = null) => ({
  existingUserId,
  type: "oauth",
  provider: { id: "google" },
  profile: { name: "Ada", image: "https://example.com/ada.png", ...profile },
});

const password = (email: string) => ({
  existingUserId: null,
  type: "credentials",
  provider: { id: "password" },
  profile: { email },
});

// A password account with a live session, as Convex Auth would leave it.
async function passwordUser(t: ReturnType<typeof convexTest>, email: string) {
  return await t.run(async (ctx) => {
    const userId = await createOrUpdateUser(ctx, password(email));
    const accountId = await ctx.db.insert("authAccounts", {
      userId,
      provider: "password",
      providerAccountId: email,
      secret: "hash",
    });
    const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1e9 });
    await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: Date.now() + 1e9 });
    return { userId, accountId };
  });
}

const wishlistEmails = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) =>
      job.name.includes("wishlistSignup"),
    ),
  );

describe("accounts", () => {
  it("tells the owner about a new password sign-up", async () => {
    const t = convexTest(schema, modules);
    await passwordUser(t, "a@example.com");
    const jobs = await wishlistEmails(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].args[0]).toEqual({ email: "a@example.com" });
  });

  it("tells the owner about a new Google user, but not about returning or linked ones", async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run((ctx) =>
      createOrUpdateUser(ctx, google({ email: "g@example.com", emailVerified: true })),
    );
    await t.run((ctx) => createOrUpdateUser(ctx, google({ email: "g@example.com", emailVerified: true }, userId)));
    await passwordUser(t, "p@example.com");
    await t.run((ctx) => createOrUpdateUser(ctx, google({ email: "p@example.com", emailVerified: true })));
    expect((await wishlistEmails(t)).map((job) => job.args[0])).toEqual([
      { email: "g@example.com" },
      { email: "p@example.com" },
    ]);
  });

  it("links a verified Google sign-in to the password account and removes the password", async () => {
    const t = convexTest(schema, modules);
    const { userId } = await passwordUser(t, "a@example.com");
    await t.run((ctx) => ctx.db.patch("users", userId, { approvedAt: 123 }));
    const linked = await t.run((ctx) =>
      createOrUpdateUser(ctx, google({ email: "a@example.com", emailVerified: true })),
    );
    expect(linked).toBe(userId);
    const state = await t.run(async (ctx) => ({
      user: await ctx.db.get("users", userId),
      accounts: await ctx.db.query("authAccounts").collect(),
      sessions: await ctx.db.query("authSessions").collect(),
      tokens: await ctx.db.query("authRefreshTokens").collect(),
      users: await ctx.db.query("users").collect(),
    }));
    // Keeps its place off the wishlist.
    expect(state.user).toMatchObject({ name: "Ada", approvedAt: 123 });
    expect(state.user?.emailVerificationTime).toBeTypeOf("number");
    expect(state.accounts).toHaveLength(0);
    expect(state.sessions).toHaveLength(0);
    expect(state.tokens).toHaveLength(0);
    expect(state.users).toHaveLength(1);
  });

  it("keeps the password of an account whose email is already verified", async () => {
    const t = convexTest(schema, modules);
    const { userId } = await passwordUser(t, "a@example.com");
    await t.run((ctx) => ctx.db.patch("users", userId, { emailVerificationTime: 1 }));
    await t.run((ctx) => createOrUpdateUser(ctx, google({ email: "a@example.com", emailVerified: true })));
    expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(1);
  });

  it("does not link when Google hasn't verified the email", async () => {
    const t = convexTest(schema, modules);
    const { userId } = await passwordUser(t, "a@example.com");
    const other = await t.run((ctx) =>
      createOrUpdateUser(ctx, google({ email: "a@example.com", emailVerified: false })),
    );
    expect(other).not.toBe(userId);
    expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.get("users", other)))?.approvedAt).toBeUndefined();
  });

  it("updates the profile when a Google user signs in again", async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run((ctx) =>
      createOrUpdateUser(ctx, google({ email: "g@example.com", emailVerified: true })),
    );
    await t.run((ctx) =>
      createOrUpdateUser(ctx, google({ email: "g@example.com", emailVerified: true, name: "Ada L." }, userId)),
    );
    expect(await t.run((ctx) => ctx.db.get("users", userId))).toMatchObject({ name: "Ada L." });
  });

  it("refuses a password sign-up for an email a Google account already uses", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => createOrUpdateUser(ctx, google({ email: "g@example.com", emailVerified: true })));
    await expect(t.run((ctx) => createOrUpdateUser(ctx, password("g@example.com")))).rejects.toThrow(
      /already exists/,
    );
  });
});

describe("email case", () => {
  it("stores and matches emails in lowercase", async () => {
    const t = convexTest(schema, modules);
    const { userId } = await passwordUser(t, "Ada@Example.com");
    expect((await t.run((ctx) => ctx.db.get("users", userId)))?.email).toBe("ada@example.com");
    const linked = await t.run((ctx) =>
      createOrUpdateUser(ctx, google({ email: "ADA@example.com", emailVerified: true })),
    );
    expect(linked).toBe(userId);
  });

  it("finds accounts for admin grants regardless of case", async () => {
    const t = convexTest(schema, modules);
    const { userId } = await passwordUser(t, "ada@example.com");
    await t.mutation(internal.admin.grant, { email: " Ada@Example.COM " });
    const roles = await t.run((ctx) => ctx.db.query("roles").collect());
    expect(roles.map((r) => r.userId)).toEqual([userId]);
  });

  it("lowercases existing accounts once, leaving clashes alone", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const make = async (email: string) => {
        const userId = await ctx.db.insert("users", { email });
        await ctx.db.insert("authAccounts", { userId, provider: "password", providerAccountId: email, secret: "x" });
        return userId;
      };
      return {
        mixed: await make("Kuba@Example.com"),
        lower: await make("ola@example.com"),
        clashA: await make("Same@example.com"),
        clashB: await make("same@example.com"),
      };
    });
    const result = await t.mutation(internal.migrations.lowercaseEmails, {});
    expect(result).toMatchObject({ changed: 1, skipped: [ids.clashA], done: true });
    const state = await t.run(async (ctx) => ({
      users: await ctx.db.query("users").collect(),
      logins: await ctx.db.query("authAccounts").collect(),
    }));
    const emailOf = (id: Id<"users">) => state.users.find((u) => u._id === id)?.email;
    const loginOf = (id: Id<"users">) => state.logins.find((a) => a.userId === id)?.providerAccountId;
    expect([emailOf(ids.mixed), loginOf(ids.mixed)]).toEqual(["kuba@example.com", "kuba@example.com"]);
    expect([emailOf(ids.clashA), loginOf(ids.clashA)]).toEqual(["Same@example.com", "Same@example.com"]);
    expect(emailOf(ids.lower)).toBe("ola@example.com");
  });
});
