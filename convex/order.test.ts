/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
afterEach(() => void vi.useRealTimers());

const item = (key: string) => ({ kind: "lemma", key, text: key, gloss: key });
const card = (key: string) => ({ itemKeys: [key], kind: "meaning", prompt: key, answer: key, accepted: [key] });

function setup() {
  const t = convexTest(schema, modules);
  const signUp = async (email: string, name: string) => {
    const { userId, sessionId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email, name, approvedAt: 1 });
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1e9 });
      return { userId, sessionId };
    });
    const as = t.withIdentity({ subject: `${userId}|${sessionId}` });
    const profileId = await as.mutation(api.profiles.create, { name: "Francés", baseLang: "es", targetLang: "fr" });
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
    const lesson = async (unit: { newUnitTitle: string } | { unitId: Id<"units"> }, title: string) => {
      const { structuredContent } = await call("create_lesson", {
        ...unit,
        title,
        items: [item(title.toLowerCase())],
        cards: [card(title.toLowerCase())],
        fillStudyMaterial: false,
      });
      return structuredContent as { unitId: Id<"units">; lessonId: Id<"lessons"> };
    };
    const tree = async () => await as.query(api.units.tree, { profileId, now: Date.now() });
    const unitTitles = async () => (await tree()).units.map((u) => u.title);
    const lessonTitles = async (unitId: Id<"units">) =>
      (await tree()).units.find((u) => u._id === unitId)!.lessons.map((l) => l.title);
    return { as, profileId, call, lesson, unitTitles, lessonTitles };
  };
  return { t, signUp };
}

describe("reordering", () => {
  it("lets the owner reorder units and lessons, in the app and over MCP", async () => {
    const { signUp } = setup();
    const a = await signUp("a@example.com", "Ana");
    const { unitId: u1, lessonId: l1 } = await a.lesson({ newUnitTitle: "Uno" }, "A");
    const { lessonId: l2 } = await a.lesson({ unitId: u1 }, "B");
    const { lessonId: l3 } = await a.lesson({ unitId: u1 }, "C");
    await a.lesson({ newUnitTitle: "Dos" }, "D");
    const { unitId: u3 } = await a.lesson({ newUnitTitle: "Tres" }, "E");

    await a.as.mutation(api.units.moveUnit, { profileId: a.profileId, unitId: u3, index: 0 });
    expect(await a.unitTitles()).toEqual(["Tres", "Uno", "Dos"]);
    // Out-of-range indexes clamp.
    await a.as.mutation(api.units.moveUnit, { profileId: a.profileId, unitId: u3, index: 99 });
    expect(await a.unitTitles()).toEqual(["Uno", "Dos", "Tres"]);

    await a.as.mutation(api.units.moveLesson, { lessonId: l3, index: 0 });
    expect(await a.lessonTitles(u1)).toEqual(["C", "A", "B"]);
    await a.as.mutation(api.units.moveLesson, { lessonId: l3, index: 1 });
    expect(await a.lessonTitles(u1)).toEqual(["A", "C", "B"]);

    // MCP: 1-based positions; get_curriculum follows the same order.
    expect((await a.call("update_lesson", { lessonId: l2, position: 1 })).isError).toBeFalsy();
    expect((await a.call("update_unit", { unitId: u3, position: 2 })).isError).toBeFalsy();
    const { structuredContent: curriculum } = await a.call("get_curriculum");
    expect(curriculum.units.map((u: { title: string }) => u.title)).toEqual(["Uno", "Tres", "Dos"]);
    expect(curriculum.units[0].lessons.map((l: { lessonId: string }) => l.lessonId)).toEqual([l2, l1, l3]);

    // A new unit goes to the end.
    await a.lesson({ newUnitTitle: "Cuatro" }, "F");
    expect(await a.unitTitles()).toEqual(["Uno", "Tres", "Dos", "Cuatro"]);
  });

  it("lets members arrange shared units for themselves; only editors reorder lessons", async () => {
    const { t, signUp } = setup();
    const a = await signUp("a@example.com", "Ana");
    const b = await signUp("b@example.com", "Bea");
    const c = await signUp("c@example.com", "Ceci");
    const { unitId: shared } = await a.lesson({ newUnitTitle: "Compartida" }, "A");
    const { lessonId: l2 } = await a.lesson({ unitId: shared }, "B");
    await a.lesson({ newUnitTitle: "Privada" }, "P");
    await b.lesson({ newUnitTitle: "De Bea" }, "X");
    await a.as.mutation(api.sharing.share, { unitId: shared, email: "b@example.com", role: "viewer" });
    await a.as.mutation(api.sharing.share, { unitId: shared, email: "c@example.com", role: "editor" });
    await t.mutation(internal.sharing.syncMember, { unitId: shared, profileId: b.profileId });
    await t.mutation(internal.sharing.syncMember, { unitId: shared, profileId: c.profileId });

    // The shared unit lands after the member's own units, and they can move it.
    expect(await b.unitTitles()).toEqual(["De Bea", "Compartida"]);
    await b.as.mutation(api.units.moveUnit, { profileId: b.profileId, unitId: shared, index: 0 });
    expect(await b.unitTitles()).toEqual(["Compartida", "De Bea"]);
    expect(await a.unitTitles()).toEqual(["Compartida", "Privada"]);
    // Over MCP too, as a viewer, but not a title change.
    expect((await b.call("update_unit", { unitId: shared, position: 2 })).isError).toBeFalsy();
    expect(await b.unitTitles()).toEqual(["De Bea", "Compartida"]);
    expect((await b.call("update_unit", { unitId: shared, title: "Mía" })).isError).toBe(true);

    // A viewer can't reorder lessons (they're the same for everyone).
    await expect(b.as.mutation(api.units.moveLesson, { lessonId: l2, index: 0 })).rejects.toThrow(/owner and editors/);
    expect((await b.call("update_lesson", { lessonId: l2, position: 1 })).isError).toBe(true);
    // An editor can, and everyone sees it.
    await c.as.mutation(api.units.moveLesson, { lessonId: l2, index: 0 });
    expect(await a.lessonTitles(shared)).toEqual(["B", "A"]);
    expect(await b.lessonTitles(shared)).toEqual(["B", "A"]);
  });

  it("keeps everyone else out", async () => {
    const { signUp } = setup();
    const a = await signUp("a@example.com", "Ana");
    const z = await signUp("z@example.com", "Zoe");
    const { unitId, lessonId } = await a.lesson({ newUnitTitle: "Uno" }, "A");
    await a.lesson({ unitId }, "B");

    await expect(z.as.mutation(api.units.moveUnit, { profileId: a.profileId, unitId, index: 0 })).rejects.toThrow(
      /Profile not found/,
    );
    // Someone else's unit isn't in Zoe's profile.
    await expect(z.as.mutation(api.units.moveUnit, { profileId: z.profileId, unitId, index: 0 })).rejects.toThrow(
      /Unit not found/,
    );
    await expect(z.as.mutation(api.units.moveLesson, { lessonId, index: 1 })).rejects.toThrow(/Lesson not found/);
    expect((await z.call("update_lesson", { lessonId, position: 2 })).isError).toBe(true);
    expect((await z.call("update_unit", { unitId, position: 1 })).isError).toBe(true);
    expect(await a.lessonTitles(unitId)).toEqual(["A", "B"]);
  });
});
