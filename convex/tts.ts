import { internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { speak } from "./ai/voice";
import type { TtsVoice } from "./lib/voices";

// Shared text-to-speech cache. A clip is rendered once per (language, model,
// voice, text) and reused by every learner, so items in shared units cost one TTS
// call in total. Cached files are never deleted: other rows may point at them.

// The language is part of the key because multilingual voices serve several
// languages, and the same spelling ("no", "taxi") is pronounced differently.
export function ttsCacheKey(text: string, lang: string, voice: Pick<TtsVoice, "model" | "voice">) {
  return `${lang}|${voice.model}|${voice.voice}|${text.trim().replace(/\s+/g, " ")}`;
}

export const lookup = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const hit = await ctx.db
      .query("ttsCache")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    return hit ? { storageId: hit.storageId, url: await ctx.storage.getUrl(hit.storageId) } : null;
  },
});

// Two learners can render the same clip at once; the first saved wins and the
// duplicate file is dropped.
export const save = internalMutation({
  args: { key: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { key, storageId }) => {
    const existing = await ctx.db
      .query("ttsCache")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    if (existing) {
      await ctx.storage.delete(storageId);
      return { storageId: existing.storageId, url: await ctx.storage.getUrl(existing.storageId) };
    }
    await ctx.db.insert("ttsCache", { key, storageId });
    return { storageId, url: await ctx.storage.getUrl(storageId) };
  },
});

export async function cachedSpeech(
  ctx: ActionCtx,
  text: string,
  lang: string,
  voice: Pick<TtsVoice, "model" | "voice">,
): Promise<{ storageId: Id<"_storage">; url: string | null }> {
  const key = ttsCacheKey(text, lang, voice);
  const hit = await ctx.runQuery(internal.tts.lookup, { key });
  if (hit) return hit;
  const storageId = await ctx.storage.store(await speak(text, { model: voice.model, voice: voice.voice }));
  return await ctx.runMutation(internal.tts.save, { key, storageId });
}
