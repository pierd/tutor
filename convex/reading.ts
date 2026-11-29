import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { requireProfile, requireUserIdInAction } from "./lib/auth";
import { ttsVoicesFor } from "./lib/voices";
import { speak } from "./ai/voice";
import { drawIllustration, generateReading } from "./ai/readingAi";
import { recordEvidence } from "./items";
import {
  authorNames,
  memberProfileIds,
  sameScope,
  scopeArgs,
  scopeContentProfiles,
  scopeItemIds,
  scopeTitle,
  userUnitAccess,
  type Scope,
} from "./lib/scope";
import { createAiContext } from "./lib/posthogAi";

// Reading comprehension: one AI-written text per lesson, reused until the
// learner asks for a new one. Questions are graded locally; tapping a word
// records `lookup` evidence for its item. In a shared unit every member sees
// (and can take) the texts any of them generated; a member's answers to
// someone else's text are kept in `readingResults`.

const MAX_TARGETS = 25;

// Texts for the scope the profile sees, newest first: its own, plus other
// members' in a shared lesson or unit.
async function readingsFor(ctx: QueryCtx, profileId: Id<"profiles">, scope: Scope) {
  const profiles = new Set(await scopeContentProfiles(ctx, profileId, scope));
  const { lessonId, unitId } = scope;
  const rows = await (lessonId
    ? ctx.db.query("readings").withIndex("by_lessonId", (q) => q.eq("lessonId", lessonId))
    : unitId
      ? ctx.db.query("readings").withIndex("by_unitId", (q) => q.eq("unitId", unitId))
      : ctx.db.query("readings").withIndex("by_profileId", (q) => q.eq("profileId", profileId))
  )
    .order("desc")
    .take(100);
  return rows.filter((r) => sameScope(r, scope) && profiles.has(r.profileId));
}

// Whether the profile may see the text: its own, or one from a lesson or
// unit it shares with the text's author.
async function visibleTo(ctx: QueryCtx, reading: Doc<"readings">, profileId: Id<"profiles">) {
  if (reading.profileId === profileId) return true;
  const unitId = reading.unitId ?? (reading.lessonId && (await ctx.db.get("lessons", reading.lessonId))?.unitId);
  const unit = unitId ? await ctx.db.get("units", unitId) : null;
  if (unit === null) return false;
  const members = await memberProfileIds(ctx, unit);
  return members.includes(profileId) && members.includes(reading.profileId);
}

async function resultFor(ctx: QueryCtx, readingId: Id<"readings">, profileId: Id<"profiles">) {
  return await ctx.db
    .query("readingResults")
    .withIndex("by_readingId_and_profileId", (q) => q.eq("readingId", readingId).eq("profileId", profileId))
    .unique();
}

// The text as `profileId` sees it: whose it is, and that profile's own last
// answers.
async function withUrls(ctx: QueryCtx, reading: Doc<"readings">, profileId: Id<"profiles">) {
  const { audioStorageId, illustrations, ...rest } = reading;
  const mine = reading.profileId === profileId;
  const result = mine ? null : await resultFor(ctx, reading._id, profileId);
  return {
    ...rest,
    mine,
    authorName: mine ? null : await authorNames(ctx)(reading.profileId),
    lastScore: mine ? reading.lastScore : result?.score,
    lastAnswers: mine ? reading.lastAnswers : result?.answers,
    hasAudio: audioStorageId !== undefined,
    illustrations: await Promise.all(
      (illustrations ?? []).map(async ({ paragraph, storageId, failed }) => ({
        paragraph,
        failed: failed ?? false,
        url: storageId ? await ctx.storage.getUrl(storageId) : null,
      })),
    ),
  };
}

// The newest text for the lesson (or the one being generated).
export const current = query({
  args: { profileId: v.id("profiles"), ...scopeArgs },
  handler: async (ctx, { profileId, lessonId, unitId }) => {
    await requireProfile(ctx, profileId);
    const [latest] = await readingsFor(ctx, profileId, { lessonId, unitId });
    return latest ? await withUrls(ctx, latest, profileId) : null;
  },
});

export const get = query({
  args: { readingId: v.id("readings"), profileId: v.id("profiles") },
  handler: async (ctx, { readingId, profileId }) => {
    await requireProfile(ctx, profileId);
    const reading = await ctx.db.get("readings", readingId);
    if (reading === null || !(await visibleTo(ctx, reading, profileId))) return null;
    return await withUrls(ctx, reading, profileId);
  },
});

// Earlier texts for the lesson, newest first, to revisit.
export const history = query({
  args: { profileId: v.id("profiles"), ...scopeArgs },
  handler: async (ctx, { profileId, lessonId, unitId }) => {
    await requireProfile(ctx, profileId);
    const rows = (await readingsFor(ctx, profileId, { lessonId, unitId })).filter((r) => r.status === "ready");
    const author = authorNames(ctx);
    return await Promise.all(
      rows.map(async (r) => {
        const mine = r.profileId === profileId;
        return {
          _id: r._id,
          _creationTime: r._creationTime,
          title: r.title ?? "",
          mine,
          authorName: mine ? null : await author(r.profileId),
          lastScore: mine ? r.lastScore : (await resultFor(ctx, r._id, profileId))?.score,
          withImages: r.withImages ?? false,
        };
      }),
    );
  },
});

export const generate = mutation({
  args: { profileId: v.id("profiles"), ...scopeArgs, withImages: v.optional(v.boolean()) },
  handler: async (ctx, { profileId, lessonId, unitId, withImages }) => {
    await requireProfile(ctx, profileId);
    await scopeItemIds(ctx, profileId, { lessonId, unitId });
    const [latest] = await readingsFor(ctx, profileId, { lessonId, unitId });
    if (latest?.status === "generating") return latest._id;
    const readingId = await ctx.db.insert("readings", {
      profileId,
      lessonId,
      unitId,
      status: "generating",
      glossary: [],
      questions: [],
      withImages: withImages ?? false,
    });
    await ctx.scheduler.runAfter(0, internal.reading.write, { readingId });
    return readingId;
  },
});

export const writeContext = internalQuery({
  args: { readingId: v.id("readings") },
  handler: async (ctx, { readingId }) => {
    const reading = await ctx.db.get("readings", readingId);
    if (reading === null || reading.status !== "generating") return null;
    const profile = await ctx.db.get("profiles", reading.profileId);
    if (profile === null) return null;
    const all = await ctx.db
      .query("items")
      .withIndex("by_profileId_and_kind_and_key", (q) => q.eq("profileId", profile._id))
      .take(500);
    const scope = { lessonId: reading.lessonId, unitId: reading.unitId };
    const scoped = await scopeItemIds(ctx, profile._id, scope);
    const lessonTitle = await scopeTitle(ctx, scope);
    let targets: Doc<"items">[];
    if (scoped) {
      const ids = new Set(scoped);
      targets = all.filter((item) => ids.has(item._id));
    } else {
      // Everything: what's due or weakest among practised items.
      targets = all.filter((item) => item.reps > 0 || item.lapses > 0).sort((a, b) => a.due - b.due);
    }
    const known = all
      .filter((item) => item.reps > 0 && item.kind !== "grammar")
      .sort((a, b) => b.intervalDays - a.intervalDays)
      .slice(0, 40)
      .map((item) => item.text);
    const earlier = (await readingsFor(ctx, profile._id, scope))
      .flatMap((r) => (r.title ? [r.title] : []))
      .slice(0, 10);
    return {
      profile,
      withImages: reading.withImages ?? false,
      lessonTitle,
      targets: targets.slice(0, MAX_TARGETS).map(({ key, text, gloss }) => ({ key, text, gloss })),
      known,
      avoidTitles: earlier,
    };
  },
});

export const write = internalAction({
  args: { readingId: v.id("readings") },
  handler: async (ctx, { readingId }) => {
    const c = await ctx.runQuery(internal.reading.writeContext, { readingId });
    if (c === null) return null;
    try {
      const reading = await generateReading({
        baseLang: c.profile.baseLang,
        targetLang: c.profile.targetLang,
        goal: c.profile.goal,
        lessonTitle: c.lessonTitle,
        targets: c.targets,
        known: c.known,
        avoidTitles: c.avoidTitles,
        withImages: c.withImages,
      }, createAiContext({ scheduler: ctx.scheduler, distinctId: c.profile.userId }));
      await ctx.runMutation(internal.reading.save, { readingId, ...reading, illustrations: reading.illustrations ?? [] });
    } catch (e) {
      await ctx.runMutation(internal.reading.fail, { readingId, error: e instanceof Error ? e.message : String(e) });
    }
    return null;
  },
});

export const save = internalMutation({
  args: {
    readingId: v.id("readings"),
    title: v.string(),
    text: v.string(),
    glossary: v.array(v.object({ surface: v.string(), gloss: v.string(), itemKey: v.optional(v.string()) })),
    questions: v.array(
      v.object({
        kind: v.union(v.literal("truefalse"), v.literal("choice")),
        question: v.string(),
        options: v.array(v.string()),
        answerIndex: v.number(),
        explanation: v.optional(v.string()),
        itemKeys: v.array(v.string()),
      }),
    ),
    illustrations: v.array(v.object({ paragraph: v.number(), prompt: v.string() })),
  },
  handler: async (ctx, { readingId, illustrations, ...content }) => {
    await ctx.db.patch("readings", readingId, { ...content, illustrations, status: "ready" });
    // The text is readable right away; pictures fill in as they're drawn.
    for (const index of illustrations.keys()) {
      await ctx.scheduler.runAfter(0, internal.reading.draw, { readingId, index });
    }
    return null;
  },
});

export const illustrationPrompt = internalQuery({
  args: { readingId: v.id("readings"), index: v.number() },
  handler: async (ctx, { readingId, index }) => {
    const reading = await ctx.db.get("readings", readingId);
    const prompt = reading?.illustrations?.[index]?.prompt;
    if (!reading || !prompt) return null;
    const profile = await ctx.db.get("profiles", reading.profileId);
    return profile ? { prompt, userId: profile.userId } : null;
  },
});

export const draw = internalAction({
  args: { readingId: v.id("readings"), index: v.number() },
  handler: async (ctx, { readingId, index }) => {
    const illustration = await ctx.runQuery(internal.reading.illustrationPrompt, { readingId, index });
    if (illustration === null) return null;
    try {
      const aiContext = createAiContext({ scheduler: ctx.scheduler, distinctId: illustration.userId });
      const storageId = await ctx.storage.store(await drawIllustration(illustration.prompt, aiContext));
      await ctx.runMutation(internal.reading.saveIllustration, { readingId, index, storageId });
    } catch (e) {
      console.warn("Illustration failed", e);
      await ctx.runMutation(internal.reading.saveIllustration, { readingId, index });
    }
    return null;
  },
});

export const saveIllustration = internalMutation({
  args: { readingId: v.id("readings"), index: v.number(), storageId: v.optional(v.id("_storage")) },
  handler: async (ctx, { readingId, index, storageId }) => {
    const reading = await ctx.db.get("readings", readingId);
    if (reading === null || !reading.illustrations?.[index]) return null;
    const illustrations = reading.illustrations.map((ill, i) =>
      i === index ? { ...ill, storageId, failed: storageId === undefined } : ill,
    );
    await ctx.db.patch("readings", readingId, { illustrations });
    return null;
  },
});

export const fail = internalMutation({
  args: { readingId: v.id("readings"), error: v.string() },
  handler: async (ctx, { readingId, error }) => {
    await ctx.db.patch("readings", readingId, { status: "failed", error });
    return null;
  },
});

// Records the outcome: lookups are soft fails for their items; questions
// answered correctly credit the items they test (wrong answers only count as
// exposure, since a comprehension slip doesn't pin down a word).
// `profileId` is the reader's: evidence goes to their items, also for a text
// another member generated.
export const submit = mutation({
  args: {
    readingId: v.id("readings"),
    profileId: v.id("profiles"),
    answers: v.array(v.number()),
    lookedUp: v.array(v.string()),
  },
  handler: async (ctx, { readingId, profileId, answers, lookedUp }) => {
    await requireProfile(ctx, profileId);
    const reading = await ctx.db.get("readings", readingId);
    if (reading === null || reading.status !== "ready" || !(await visibleTo(ctx, reading, profileId))) {
      throw new Error("Reading not found");
    }
    const items = await ctx.db
      .query("items")
      .withIndex("by_profileId_and_kind_and_key", (q) => q.eq("profileId", profileId))
      .take(2000);
    const byKey = new Map(items.map((item) => [item.key, item]));
    const outcomes = new Map<string, "correct" | "exposure" | "lookup">();
    reading.questions.forEach((question, i) => {
      const correct = answers[i] === question.answerIndex;
      for (const key of question.itemKeys) {
        if (outcomes.get(key) !== "exposure") outcomes.set(key, correct ? "correct" : "exposure");
      }
    });
    for (const key of lookedUp.slice(0, 100)) outcomes.set(key, "lookup");
    for (const [key, outcome] of outcomes) {
      const item = byKey.get(key.trim().toLowerCase());
      if (item) await recordEvidence(ctx, item, { outcome, source: "reading" });
    }
    const score = reading.questions.length
      ? reading.questions.filter((q, i) => answers[i] === q.answerIndex).length / reading.questions.length
      : 0;
    if (reading.profileId === profileId) {
      await ctx.db.patch("readings", readingId, { lastScore: score, lastAnswers: answers });
    } else {
      const result = await resultFor(ctx, readingId, profileId);
      if (result) await ctx.db.patch("readingResults", result._id, { score, answers });
      else await ctx.db.insert("readingResults", { readingId, profileId, score, answers });
    }
    return score;
  },
});

// ---- Read aloud ---------------------------------------------------------------

// A text the user may hear: theirs, or one shared with them through a unit.
export const ownedReading = internalQuery({
  args: { readingId: v.id("readings"), userId: v.id("users") },
  handler: async (ctx, { readingId, userId }) => {
    const reading = await ctx.db.get("readings", readingId);
    if (reading === null) return null;
    const profile = await ctx.db.get("profiles", reading.profileId);
    if (profile === null) return null;
    if (profile.userId !== userId) {
      const unitId = reading.unitId ?? (reading.lessonId && (await ctx.db.get("lessons", reading.lessonId))?.unitId);
      const unit = unitId ? await ctx.db.get("units", unitId) : null;
      const access = unit && (await userUnitAccess(ctx, userId, unit));
      if (!access || !(await visibleTo(ctx, reading, access.profileId))) return null;
    }
    const audioUrl = reading.audioStorageId ? await ctx.storage.getUrl(reading.audioStorageId) : null;
    return { text: reading.text, targetLang: profile.targetLang, audioUrl };
  },
});

export const saveAudio = internalMutation({
  args: { readingId: v.id("readings"), storageId: v.id("_storage") },
  handler: async (ctx, { readingId, storageId }) => {
    await ctx.db.patch("readings", readingId, { audioStorageId: storageId });
    return await ctx.storage.getUrl(storageId);
  },
});

// TTS of the whole text, rendered on first request and kept.
export const audio = action({
  args: { readingId: v.id("readings") },
  handler: async (ctx, { readingId }): Promise<string | null> => {
    const userId = await requireUserIdInAction(ctx);
    const reading = await ctx.runQuery(internal.reading.ownedReading, { readingId, userId });
    if (reading === null || !reading.text) throw new Error("Reading not found");
    if (reading.audioUrl) return reading.audioUrl;
    const voice = ttsVoicesFor(reading.targetLang)[0];
    const storageId = await ctx.storage.store(await speak(reading.text, { model: voice.model, voice: voice.voice }));
    return await ctx.runMutation(internal.reading.saveAudio, { readingId, storageId });
  },
});

// npx convex run reading:smokeTest '{"baseLang":"es","targetLang":"fr","withImages":true}'
export const smokeTest = internalAction({
  args: { baseLang: v.string(), targetLang: v.string(), withImages: v.optional(v.boolean()) },
  handler: async (ctx, { baseLang, targetLang, withImages }) => {
    const started = Date.now();
    const reading = await generateReading({
      baseLang,
      targetLang,
      lessonTitle: "Être",
      targets: [
        { key: "être", text: "être", gloss: "ser, estar" },
        { key: "present:etre", text: "Présent : être", gloss: "presente de être" },
      ],
      known: ["je", "tu", "il", "elle", "nous", "avoir", "maison", "content", "grand"],
      avoidTitles: [],
      withImages,
    });
    const ms = Date.now() - started;
    const first = reading.illustrations?.[0];
    if (!first) return { ms, ...reading };
    const t0 = Date.now();
    const blob = await drawIllustration(first.prompt);
    const storageId = await ctx.storage.store(blob);
    return { ms, ...reading, imageMs: Date.now() - t0, imageBytes: blob.size, imageUrl: await ctx.storage.getUrl(storageId) };
  },
});
