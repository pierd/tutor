/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
afterEach(() => void vi.useRealTimers());

// A learner with être (+ présent and passé composé) and three form cards.
async function setup() {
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
  const a = await signUp("a@example.com");
  const ids = await t.run(async (ctx) => {
    const srs = { due: 0, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, suspended: false };
    const item = (kind: "lemma" | "grammar", key: string) =>
      ctx.db.insert("items", { profileId: a.profileId, kind, key, text: key, ...srs });
    const etre = await item("lemma", "être");
    const present = await item("grammar", "présent");
    const past = await item("grammar", "passé composé");
    const card = (prompt: string, answer: string, grammar: Id<"items">) =>
      ctx.db.insert("cards", { profileId: a.profileId, itemIds: [etre, grammar], kind: "form", prompt, cue: "être", answer, accepted: [answer] });
    return {
      etre,
      present,
      past,
      suis: await card("je ___ là", "suis", present),
      sont: await card("ils ___ là", "sont", present),
      ete: await card("j'ai ___ là", "été", past),
    };
  });
  return { t, signUp, a, ids };
}

describe("drill", () => {
  it("keeps stats per form and only counts first tries toward progress", async () => {
    const { t, a, ids } = await setup();
    await a.as.mutation(api.drill.answer, { cardId: ids.suis, correct: true, firstTry: true });
    await a.as.mutation(api.drill.answer, { cardId: ids.sont, correct: false, firstTry: true });
    await a.as.mutation(api.drill.answer, { cardId: ids.sont, correct: true, firstTry: false });

    const deck = await a.as.query(api.drill.deck, { profileId: a.profileId });
    const byId = new Map(deck.cards.map((c) => [c._id, c]));
    expect(byId.get(ids.suis)?.stats).toMatchObject({ correct: 1, incorrect: 0, streak: 1 });
    expect(byId.get(ids.sont)?.stats).toMatchObject({ correct: 1, incorrect: 1, streak: 1 });
    expect(byId.get(ids.ete)?.stats).toBeNull();
    expect(deck.grammar.map((g) => g.text).sort()).toEqual(["passé composé", "présent"]);

    // être: one correct and one incorrect first try; the re-ask isn't evidence.
    const evidence = await t.run((ctx) =>
      ctx.db.query("evidence").withIndex("by_itemId", (q) => q.eq("itemId", ids.etre)).collect(),
    );
    expect(evidence.map((e) => e.outcome).sort()).toEqual(["correct", "incorrect"]);
  });

  it("edits, adds and deletes cards, and shows their stats on the item", async () => {
    const { t, a, ids } = await setup();
    await a.as.mutation(api.drill.answer, { cardId: ids.sont, correct: false, firstTry: true });
    await a.as.mutation(api.cards.update, { cardId: ids.sont, prompt: "elles ___ là" });
    const added = await a.as.mutation(api.cards.add, { itemId: ids.etre, kind: "form", prompt: "nous ___ là", cue: "être", answer: "sommes" });
    await expect(
      a.as.mutation(api.cards.add, { itemId: ids.etre, kind: "form", prompt: "no gap", answer: "x" }),
    ).rejects.toThrow();

    const cards = await a.as.query(api.cards.forItem, { itemId: ids.etre });
    expect(cards).toHaveLength(4);
    expect(cards.find((c) => c._id === ids.sont)).toMatchObject({ prompt: "elles ___ là", editable: true, stats: { incorrect: 1 } });
    expect(cards.find((c) => c._id === added)).toMatchObject({ answer: "sommes", accepted: ["sommes"] });

    await a.as.mutation(api.cards.remove, { cardId: ids.sont });
    expect(await a.as.query(api.cards.forItem, { itemId: ids.etre })).toHaveLength(3);
    // Its stats went with it.
    expect(await t.run((ctx) => ctx.db.query("cardStats").collect())).toHaveLength(0);
  });

  it("refuses another user's cards and deck", async () => {
    const { signUp, a, ids } = await setup();
    const b = await signUp("b@example.com");
    await expect(b.as.query(api.drill.deck, { profileId: a.profileId })).rejects.toThrow();
    await expect(b.as.mutation(api.drill.answer, { cardId: ids.suis, correct: true, firstTry: true })).rejects.toThrow();
    await expect(b.as.query(api.cards.forItem, { itemId: ids.etre })).rejects.toThrow();
    await expect(b.as.query(api.cards.get, { cardId: ids.suis })).rejects.toThrow();
    await expect(b.as.query(api.drill.itemDetails, { itemId: ids.etre })).rejects.toThrow();
    await expect(b.as.mutation(api.cards.update, { cardId: ids.suis, answer: "hacked" })).rejects.toThrow();
    await expect(b.as.mutation(api.cards.remove, { cardId: ids.suis })).rejects.toThrow();
    await expect(
      b.as.mutation(api.cards.add, { itemId: ids.etre, kind: "meaning", prompt: "ser", answer: "être" }),
    ).rejects.toThrow();
    expect((await a.as.query(api.cards.get, { cardId: ids.suis }))?.answer).toBe("suis");
  });
});
