/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { initialState } from "./lib/srs";

const modules = import.meta.glob("./**/*.ts");

// Scheduled AI work (readings, sentences) must not run here.
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
afterEach(() => void vi.useRealTimers());

function setup() {
  const t = convexTest(schema, modules);
  const signUp = async (email: string) => {
    const { userId, sessionId, profileId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email, approvedAt: 1 });
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1e9 });
      const profileId = await ctx.db.insert("profiles", { userId, name: "French", baseLang: "es", targetLang: "fr" });
      return { userId, sessionId, profileId };
    });
    return { as: t.withIdentity({ subject: `${userId}|${sessionId}` }), profileId };
  };
  // A unit with two lessons sharing one item, plus an item outside the unit.
  const seed = (profileId: Id<"profiles">) =>
    t.run(async (ctx) => {
      const item = async (key: string) => {
        const itemId = await ctx.db.insert("items", { profileId, kind: "lemma", key, text: key, suspended: false, ...initialState(0) });
        await ctx.db.insert("cards", { profileId, itemIds: [itemId], kind: "meaning", prompt: key, answer: key, accepted: [key] });
        return itemId;
      };
      const [chat, chien, pain] = [await item("chat"), await item("chien"), await item("pain")];
      const unitId = await ctx.db.insert("units", { profileId, title: "Animales", order: 0 });
      for (const [order, itemIds] of [[0, [chat]], [1, [chat, chien]]] as const) {
        const lessonId = await ctx.db.insert("lessons", { profileId, unitId, title: `L${order}`, order });
        for (const itemId of itemIds) await ctx.db.insert("lessonItems", { profileId, lessonId, itemId });
      }
      return { unitId, pain };
    });
  return { t, signUp, seed };
}

describe("unit scope", () => {
  it("covers the distinct items of all the unit's lessons", async () => {
    const { signUp, seed } = setup();
    const { as, profileId } = await signUp("a@example.com");
    const { unitId } = await seed(profileId);
    const items = await as.query(api.items.list, { profileId, unitId });
    expect(items.map((i) => i.key).sort()).toEqual(["chat", "chien"]);
    const cards = await as.query(api.practice.allCards, { profileId, unitId });
    expect(cards.map((c) => c.answer).sort()).toEqual(["chat", "chien"]);
    const drawn = await as.query(api.practice.drawCards, { profileId, unitId, now: 0, seed: 1 });
    expect(drawn.map((c) => c.answer).sort()).toEqual(["chat", "chien"]);
    expect(await as.query(api.units.getUnit, { unitId })).toMatchObject({ title: "Animales" });

    // Readings and sentences are kept per unit, apart from Everything.
    await as.mutation(api.reading.generate, { profileId, unitId });
    expect(await as.query(api.reading.current, { profileId, unitId })).toMatchObject({ unitId, status: "generating" });
    expect(await as.query(api.reading.current, { profileId })).toBeNull();
    const exerciseId = await as.mutation(api.translation.next, { profileId, unitId });
    expect(await as.mutation(api.translation.next, { profileId, unitId })).toBe(exerciseId);
    expect(await as.mutation(api.translation.next, { profileId })).not.toBe(exerciseId);
  });

  it("refuses another user's unit", async () => {
    const { signUp, seed } = setup();
    const a = await signUp("a@example.com");
    const b = await signUp("b@example.com");
    const { unitId } = await seed(a.profileId);
    expect(await b.as.query(api.units.getUnit, { unitId })).toBeNull();
    expect(await b.as.query(api.units.getUnit, { unitId: "not-an-id" })).toBeNull();
    // On B's own profile, A's unit isn't found...
    await expect(b.as.query(api.items.list, { profileId: b.profileId, unitId })).rejects.toThrow("Unit not found");
    await expect(b.as.query(api.practice.allCards, { profileId: b.profileId, unitId })).rejects.toThrow("Unit not found");
    await expect(b.as.mutation(api.reading.generate, { profileId: b.profileId, unitId })).rejects.toThrow("Unit not found");
    await expect(b.as.mutation(api.translation.next, { profileId: b.profileId, unitId })).rejects.toThrow("Unit not found");
    // ...and A's profile isn't B's.
    await expect(b.as.query(api.items.list, { profileId: a.profileId, unitId })).rejects.toThrow();
  });
});
