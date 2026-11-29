/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { SyncStep } from "./sharing";
import { addLessonContent } from "./units";

const modules = import.meta.glob("./**/*.ts");

// Scheduled work (AI writing, syncs) doesn't run on its own here; tests run
// the sync themselves.
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
afterEach(() => void vi.useRealTimers());

const CHAT = { kind: "lemma", key: "chat", text: "le chat", gloss: "gato" };
const CHIEN = { kind: "lemma", key: "chien", text: "le chien", gloss: "perro" };
const card = (key: string, prompt: string, answer: string) => ({
  itemKeys: [key],
  kind: "meaning" as const,
  prompt,
  answer,
  accepted: [answer],
});

function setup() {
  const t = convexTest(schema, modules);
  const signUp = async (email: string, name: string, profile = true) => {
    const { userId, sessionId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email, name, approvedAt: 1 });
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1e9 });
      return { userId, sessionId };
    });
    const as = t.withIdentity({ subject: `${userId}|${sessionId}` });
    const profileId = profile
      ? await as.mutation(api.profiles.create, { name: "Francés", baseLang: "es", targetLang: "fr" })
      : (null as unknown as Id<"profiles">);
    const token = await as.action(api.apiTokens.create, { name: "Claude" });
    const call = async (name: string, args: unknown = {}) => {
      const res = await t.fetch("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- shape differs per tool
      return (await res.json()).result as { content: { text: string }[]; structuredContent?: any; isError?: boolean };
    };
    return { as, userId, profileId, call };
  };
  // Runs every step of a member's sync.
  const sync = async (unitId: Id<"units">, profileId: Id<"profiles">) => {
    let step: SyncStep | null | undefined;
    do step = await t.mutation(internal.sharing.syncMember, { unitId, profileId, ...(step && { step }) });
    while (step);
  };
  // Owner A with a unit "Animales" (lesson "Mascotas": chat), shared with B.
  const shared = async (role: "viewer" | "editor") => {
    const a = await signUp("a@example.com", "Ana");
    const b = await signUp("b@example.com", "Bea");
    const { unitId, lessonId } = (
      await a.call("create_lesson", {
        newUnitTitle: "Animales",
        title: "Mascotas",
        items: [CHAT],
        cards: [card("chat", "gato", "le chat")],
        fillStudyMaterial: false,
      })
    ).structuredContent;
    await a.as.mutation(api.sharing.share, { unitId, email: "B@example.com ", role });
    await sync(unitId, b.profileId);
    return { a, b, unitId: unitId as Id<"units">, lessonId: lessonId as Id<"lessons"> };
  };
  return { t, signUp, sync, shared };
}

describe("sharing a unit", () => {
  it("shows up for the member, marked, with their own copies and progress", async () => {
    const { t, shared } = setup();
    const { a, b, unitId, lessonId } = await shared("viewer");
    const now = Date.now();
    const bTree = await b.as.query(api.units.tree, { profileId: b.profileId, now });
    expect(bTree.units).toMatchObject([
      { _id: unitId, title: "Animales", sharing: { role: "viewer", ownerName: "Ana" }, lessons: [{ _id: lessonId }] },
    ]);
    const aTree = await a.as.query(api.units.tree, { profileId: a.profileId, now });
    expect(aTree.units[0].sharing).toEqual({ role: "owner", members: 1 });
    expect(await b.as.query(api.units.getLesson, { lessonId })).toMatchObject({
      access: { profileId: b.profileId, role: "viewer" },
    });

    // B practises their own copy: A's progress doesn't move.
    const [bItem] = await b.as.query(api.items.list, { profileId: b.profileId, lessonId });
    expect(bItem).toMatchObject({ profileId: b.profileId, key: "chat", gloss: "gato" });
    const [bCard] = await b.as.query(api.practice.allCards, { profileId: b.profileId, lessonId });
    await b.as.mutation(api.practice.answerCard, { cardId: bCard._id, correct: true, mode: "choice" });
    const [aItem] = await a.as.query(api.items.list, { profileId: a.profileId, lessonId });
    expect(aItem.reps).toBe(0);
    expect((await t.run((ctx) => ctx.db.get("items", bItem._id)))!.reps).toBe(1);

    // The owner's sharing panel lists B.
    expect(await a.as.query(api.sharing.forUnit, { unitId })).toMatchObject({
      role: "owner",
      shares: [{ name: "Bea", role: "viewer", pending: null }],
    });
    expect(await b.as.query(api.sharing.forUnit, { unitId })).toMatchObject({ role: "viewer", ownerName: "Ana" });
  });

  it("syncs a big unit in steps, and doesn't queue a sync per change", async () => {
    const { t, shared } = setup();
    const { a, b, unitId, lessonId } = await shared("viewer");
    // Thousands of cards once broke the single-transaction sync (read limit).
    const before = Date.now();
    const keys = Array.from({ length: 400 }, (_, i) => `mot${i}`);
    await t.run((ctx) =>
      addLessonContent(ctx, a.profileId, lessonId, {
        items: keys.map((key) => ({ kind: "lemma" as const, key, text: key })),
        cards: keys.flatMap((key) => [card(key, `${key}?`, key), card(key, `¿${key}?`, key)]),
      }),
    );
    await a.call("add_to_lesson", { lessonId, items: [CHIEN], cards: [] });
    const syncs = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("syncMember") && job._creationTime >= before && !job.args[0].step,
      ),
    );
    expect(syncs).toHaveLength(1);

    let steps = 0;
    let step: SyncStep | null | undefined;
    do {
      step = await t.mutation(internal.sharing.syncMember, { unitId, profileId: b.profileId, ...(step && { step }) });
      steps++;
    } while (step);
    expect(steps).toBeGreaterThan(4);
    expect(await b.as.query(api.items.list, { profileId: b.profileId, lessonId })).toHaveLength(402);
    expect(await b.as.query(api.practice.allCards, { profileId: b.profileId, lessonId })).toHaveLength(801);
  });

  it("keeps copies in sync with the owner's edits", async () => {
    const { shared, sync } = setup();
    const { a, b, unitId, lessonId } = await shared("viewer");
    await a.call("add_to_lesson", { lessonId, items: [CHIEN], cards: [card("chien", "perro", "le chien")] });
    const [aCard] = (await a.call("list_cards", { lessonId, search: "gato" })).structuredContent.cards;
    await a.call("update_cards", { cards: [{ cardId: aCard.cardId, answer: "un chat" }] });
    await sync(unitId, b.profileId);
    expect((await b.as.query(api.items.list, { profileId: b.profileId, lessonId })).map((i) => i.key).sort()).toEqual([
      "chat",
      "chien",
    ]);
    const answers = async () =>
      (await b.as.query(api.practice.allCards, { profileId: b.profileId, lessonId })).map((c) => c.answer).sort();
    expect(await answers()).toEqual(["le chien", "un chat"]);
    await a.call("delete_cards", { cardIds: [aCard.cardId] });
    await sync(unitId, b.profileId);
    expect(await answers()).toEqual(["le chien"]);
  });

  it("lets editors change content (at the owner's) but not viewers", async () => {
    const viewer = setup();
    const v = await viewer.shared("viewer");
    const refused = await v.b.call("add_to_lesson", { lessonId: v.lessonId, items: [CHIEN], cards: [] });
    expect(refused).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("viewer") }] });
    const created = await v.b.call("create_lesson", {
      unitId: v.unitId,
      title: "X",
      items: [CHIEN],
      cards: [card("chien", "perro", "le chien")],
      fillStudyMaterial: false,
    });
    expect(created).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("viewer") }] });
    // A viewer's copy of a shared card can't be edited either.
    const [vCard] = (await v.b.call("list_cards", { lessonId: v.lessonId })).structuredContent.cards;
    expect((await v.b.call("update_cards", { cards: [{ cardId: vCard.cardId, answer: "x" }] })).isError).toBe(true);

    const editor = setup();
    const e = await editor.shared("editor");
    const added = await e.b.call("add_to_lesson", { lessonId: e.lessonId, items: [CHIEN], cards: [card("chien", "perro", "le chien")] });
    expect(added.isError).toBeFalsy();
    // The editor sees their own copies right away; the owner has the originals.
    expect(added.structuredContent.items.map((i: { key: string }) => i.key).sort()).toEqual(["chat", "chien"]);
    const ownerItems = await e.a.as.query(api.items.list, { profileId: e.a.profileId, lessonId: e.lessonId });
    expect(ownerItems.map((i) => i.key).sort()).toEqual(["chat", "chien"]);
    // An editor's fix to a copy lands on the owner's item.
    const chien = added.structuredContent.items.find((i: { key: string }) => i.key === "chien");
    await e.b.call("update_items", { items: [{ itemId: chien.itemId, gloss: "el perro" }] });
    expect(ownerItems.find((i) => i.key === "chien")!._id).toBeDefined();
    const after = await e.a.as.query(api.items.list, { profileId: e.a.profileId, lessonId: e.lessonId });
    expect(after.find((i) => i.key === "chien")!.gloss).toBe("el perro");
    // Only the owner shares.
    await expect(
      e.b.as.mutation(api.sharing.share, { unitId: e.unitId, email: "a@example.com", role: "viewer" }),
    ).rejects.toThrow("Only the unit's owner");
  });

  it("shares generated texts, each member with their own answers", async () => {
    const { t, shared } = setup();
    const { a, b, lessonId } = await shared("viewer");
    const readingId = await b.as.mutation(api.reading.generate, { profileId: b.profileId, lessonId });
    await t.run((ctx) =>
      ctx.db.patch("readings", readingId, {
        status: "ready",
        title: "Le chat",
        text: "Le chat dort.",
        questions: [{ kind: "truefalse", question: "?", options: ["true", "false"], answerIndex: 0, itemKeys: ["chat"] }],
      }),
    );
    expect(await a.as.query(api.reading.history, { profileId: a.profileId, lessonId })).toMatchObject([
      { _id: readingId, mine: false, authorName: "Bea" },
    ]);
    expect(await b.as.query(api.reading.history, { profileId: b.profileId, lessonId })).toMatchObject([
      { _id: readingId, mine: true, authorName: null },
    ]);
    await a.as.mutation(api.reading.submit, { readingId, profileId: a.profileId, answers: [0], lookedUp: [] });
    expect(await a.as.query(api.reading.get, { readingId, profileId: a.profileId })).toMatchObject({ lastScore: 1 });
    expect((await b.as.query(api.reading.get, { readingId, profileId: b.profileId }))!.lastScore).toBeUndefined();
    // A's answer credited A's item.
    const [aItem] = await a.as.query(api.items.list, { profileId: a.profileId, lessonId });
    expect(aItem.reps).toBe(1);
  });

  it("waits for a matching profile, and a member can leave", async () => {
    const { signUp, sync, t } = setup();
    const a = await signUp("a@example.com", "Ana");
    const c = await signUp("c@example.com", "Cy", false);
    const { unitId } = (
      await a.call("create_lesson", {
        newUnitTitle: "Animales",
        title: "Mascotas",
        items: [CHAT],
        cards: [card("chat", "gato", "le chat")],
        fillStudyMaterial: false,
      })
    ).structuredContent;
    await a.as.mutation(api.sharing.share, { unitId, email: "c@example.com", role: "editor" });
    expect((await a.as.query(api.sharing.forUnit, { unitId }))!.shares).toMatchObject([{ pending: "noProfile" }]);
    // An English→French profile doesn't match the es→fr unit.
    await c.as.mutation(api.profiles.create, { name: "French", baseLang: "en", targetLang: "fr" });
    expect((await a.as.query(api.sharing.forUnit, { unitId }))!.shares).toMatchObject([{ pending: "noProfile" }]);
    const profileId = await c.as.mutation(api.profiles.create, { name: "Francés", baseLang: "es", targetLang: "fr" });
    expect((await a.as.query(api.sharing.forUnit, { unitId }))!.shares).toMatchObject([{ pending: null }]);
    await sync(unitId, profileId);
    expect((await c.as.query(api.units.tree, { profileId, now: Date.now() })).units).toHaveLength(1);

    await c.as.mutation(api.sharing.leave, { unitId });
    expect((await c.as.query(api.units.tree, { profileId, now: Date.now() })).units).toHaveLength(0);
    expect(await c.as.query(api.units.getUnit, { unitId })).toBeNull();
    // Their items (and progress) stay in their profile.
    const items = await t.run((ctx) =>
      ctx.db.query("items").withIndex("by_profileId_and_kind_and_key", (q) => q.eq("profileId", profileId)).collect(),
    );
    expect(items.map((i) => i.key)).toEqual(["chat"]);
  });

  it("lets the recipient pick among several matching profiles, and move it", async () => {
    const { signUp, sync, t } = setup();
    const a = await signUp("a@example.com", "Ana");
    const b = await signUp("b@example.com", "Bea");
    const second = await b.as.mutation(api.profiles.create, { name: "Francés 2", baseLang: "es", targetLang: "fr" });
    const other = await b.as.mutation(api.profiles.create, { name: "Inglés", baseLang: "es", targetLang: "en" });
    const { unitId } = (
      await a.call("create_lesson", {
        newUnitTitle: "Animales",
        title: "Mascotas",
        items: [CHAT],
        cards: [card("chat", "gato", "le chat")],
        fillStudyMaterial: false,
      })
    ).structuredContent;
    await a.as.mutation(api.sharing.share, { unitId, email: "b@example.com", role: "viewer" });
    // Two es→fr profiles: nothing is placed until B picks.
    expect((await a.as.query(api.sharing.forUnit, { unitId }))!.shares).toMatchObject([{ pending: "choosing" }]);
    const [pending] = await b.as.query(api.sharing.pendingForMe, {});
    expect(pending).toMatchObject({ unitTitle: "Animales", ownerName: "Ana", role: "viewer" });
    expect(pending.profileIds.sort()).toEqual([b.profileId, second].sort());
    await expect(b.as.mutation(api.sharing.place, { shareId: pending.shareId, profileId: other })).rejects.toThrow();
    // Another user can't place B's share.
    const c = await signUp("c@example.com", "Cy");
    await expect(c.as.mutation(api.sharing.place, { shareId: pending.shareId, profileId: c.profileId })).rejects.toThrow(
      "Share not found",
    );

    await b.as.mutation(api.sharing.place, { shareId: pending.shareId, profileId: second });
    await sync(unitId, second);
    expect(await b.as.query(api.sharing.pendingForMe, {})).toEqual([]);
    const units = async (profileId: Id<"profiles">) =>
      (await b.as.query(api.units.tree, { profileId, now: Date.now() })).units.length;
    expect([await units(b.profileId), await units(second)]).toEqual([0, 1]);
    expect(await b.as.query(api.sharing.forUnit, { unitId })).toMatchObject({ profileId: second });

    // Moving it: the lessons leave the old profile, its items stay there.
    await b.as.mutation(api.sharing.place, { shareId: pending.shareId, profileId: b.profileId });
    await sync(unitId, b.profileId);
    expect([await units(b.profileId), await units(second)]).toEqual([1, 0]);
    const left = await t.run((ctx) =>
      ctx.db.query("items").withIndex("by_profileId_and_kind_and_key", (q) => q.eq("profileId", second)).collect(),
    );
    expect(left.map((i) => i.key)).toEqual(["chat"]);
  });

  it("keeps everyone else out", async () => {
    const { shared, signUp, t } = setup();
    const { a, unitId, lessonId } = await shared("editor");
    const d = await signUp("d@example.com", "Dan");
    expect(await d.as.query(api.units.getUnit, { unitId })).toBeNull();
    expect(await d.as.query(api.units.getLesson, { lessonId })).toBeNull();
    expect(await d.as.query(api.sharing.forUnit, { unitId })).toBeNull();
    await expect(d.as.query(api.items.list, { profileId: d.profileId, lessonId })).rejects.toThrow("Lesson not found");
    await expect(d.as.query(api.items.list, { profileId: d.profileId, unitId })).rejects.toThrow("Unit not found");
    await expect(d.as.mutation(api.reading.generate, { profileId: d.profileId, unitId })).rejects.toThrow();
    expect((await d.call("get_lesson", { lessonId })).isError).toBe(true);
    await expect(
      d.as.mutation(api.sharing.share, { unitId, email: "d@example.com", role: "editor" }),
    ).rejects.toThrow("Only the unit's owner");
    const readingId = await a.as.mutation(api.reading.generate, { profileId: a.profileId, lessonId });
    await t.run((ctx) => ctx.db.patch("readings", readingId, { status: "ready" }));
    expect(await d.as.query(api.reading.get, { readingId, profileId: d.profileId })).toBeNull();
    await expect(
      d.as.mutation(api.reading.submit, { readingId, profileId: d.profileId, answers: [], lookedUp: [] }),
    ).rejects.toThrow("Reading not found");
    // Unknown emails and the owner themselves are refused.
    await expect(a.as.mutation(api.sharing.share, { unitId, email: "nobody@example.com", role: "viewer" })).rejects.toThrow(
      "noSuchUser",
    );
    await expect(a.as.mutation(api.sharing.share, { unitId, email: "a@example.com", role: "viewer" })).rejects.toThrow(
      "ownUnit",
    );
  });
});
