/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import { ttsCacheKey } from "./tts";

const modules = import.meta.glob("./**/*.ts");
const voice = { model: "deepgram/aura-2", voice: "aura-2-agathe-fr" };

describe("tts cache", () => {
  it("keys ignore surrounding and repeated whitespace", () => {
    expect(ttsCacheKey("  Je  voudrais\nun café ", "fr", voice)).toBe(ttsCacheKey("Je voudrais un café", "fr", voice));
    expect(ttsCacheKey("Bonjour", "fr", voice)).not.toBe(ttsCacheKey("Bonjour", "fr", { ...voice, voice: "aura-2-hector-fr" }));
  });

  it("keys separate languages that share a multilingual voice", () => {
    const kore = { model: "google/gemini-3.8-flash-tts", voice: "Kore" };
    expect(ttsCacheKey("taxi", "pl", kore)).not.toBe(ttsCacheKey("taxi", "nl", kore));
  });

  it("keeps the first clip when two renders of the same text race", async () => {
    const t = convexTest(schema, modules);
    const key = ttsCacheKey("Bonjour", "fr", voice);
    const [first, second] = await t.run(async (ctx) => [
      await ctx.storage.store(new Blob(["a"], { type: "audio/mpeg" })),
      await ctx.storage.store(new Blob(["b"], { type: "audio/mpeg" })),
    ]);
    const a = await t.mutation(internal.tts.save, { key, storageId: first });
    const b = await t.mutation(internal.tts.save, { key, storageId: second });
    expect(a.storageId).toBe(first);
    expect(b.storageId).toBe(first);
    expect((await t.query(internal.tts.lookup, { key }))?.storageId).toBe(first);
    await t.run(async (ctx) => {
      expect(await ctx.db.query("ttsCache").collect()).toHaveLength(1);
      expect(await ctx.storage.get(second)).toBeNull();
    });
  });
});
