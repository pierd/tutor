import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireProfile } from "./lib/auth";
import { presentStats, profileCardStats, recordCardAnswer } from "./lib/cardStats";
import { lessonItemIds, MAX_LESSONS_PER_UNIT, scopeArgs, scopeItemIds } from "./lib/scope";
import { recordEvidence } from "./items";
import { profileCards } from "./cards";

// Drill: every card of a chosen set (e.g. présent × the verbs of a unit)
// until each one is answered right. The round itself runs in the client
// (src/lessons/drillRound.ts); the server provides the whole set with
// per-card stats and records answers.

const MAX_DECK = 2000;

// The full set for a lesson, a unit or everything, plus what the learner can
// narrow it by: the unit's lessons and the grammar points (tenses) the cards
// practise.
export const deck = query({
  args: { profileId: v.id("profiles"), ...scopeArgs },
  handler: async (ctx, { profileId, ...scope }) => {
    await requireProfile(ctx, profileId);
    const scoped = await scopeItemIds(ctx, profileId, scope);
    let cards = await profileCards(ctx, profileId);
    if (scoped) {
      const ids = new Set(scoped);
      cards = cards.filter((card) => card.itemIds.some((id) => ids.has(id)));
    }

    const itemIds = [...new Set(cards.flatMap((card) => card.itemIds))];
    const items = new Map(
      (await Promise.all(itemIds.map((id) => ctx.db.get("items", id))))
        .filter((item): item is Doc<"items"> => item !== null)
        .map((item) => [item._id, item]),
    );
    cards = cards.filter((card) => !card.itemIds.some((id) => items.get(id)?.suspended)).slice(0, MAX_DECK);

    // A unit's lessons, to narrow the set like chips.
    const lessons: { _id: Id<"lessons">; title: string; itemIds: Set<Id<"items">> }[] = [];
    if (scope.unitId && !scope.lessonId) {
      const rows = await ctx.db
        .query("lessons")
        .withIndex("by_unitId_and_order", (q) => q.eq("unitId", scope.unitId!))
        .take(MAX_LESSONS_PER_UNIT);
      for (const lesson of rows) {
        lessons.push({ _id: lesson._id, title: lesson.title, itemIds: new Set(await lessonItemIds(ctx, lesson._id, profileId)) });
      }
    }

    const grammarIds = new Set(
      cards.flatMap((card) => card.itemIds.filter((id) => items.get(id)?.kind === "grammar")),
    );
    const stats = await profileCardStats(ctx, profileId);

    return {
      cards: cards.map((card) => {
        const main = items.get(card.itemIds[0]);
        return {
          _id: card._id,
          kind: card.kind,
          prompt: card.prompt,
          cue: card.cue ?? null,
          answer: card.answer,
          accepted: card.accepted,
          itemIds: card.itemIds,
          // The word the card is about, for the miss view (its forms table).
          mainItemId: main?._id ?? null,
          lessonIds: lessons.filter((l) => card.itemIds.some((id) => l.itemIds.has(id))).map((l) => l._id),
          stats: presentStats(stats.get(card._id)),
        };
      }),
      lessons: lessons.map(({ _id, title }) => ({ _id, title })),
      grammar: [...grammarIds].map((id) => ({ _id: id, text: items.get(id)!.text })),
    };
  },
});

// An answer in a drill round. Stats always count; the word's and grammar
// point's progress only counts the first answer to a card in a round, so
// re-asks after a miss can't inflate it.
export const answer = mutation({
  args: {
    cardId: v.id("cards"),
    correct: v.boolean(),
    firstTry: v.boolean(),
    given: v.optional(v.string()),
  },
  handler: async (ctx, { cardId, correct, firstTry, given }) => {
    const card = await ctx.db.get("cards", cardId);
    if (card === null) throw new Error("Card not found");
    await requireProfile(ctx, card.profileId);
    await recordCardAnswer(ctx, card, correct, Date.now());
    if (!firstTry) return null;
    for (const itemId of card.itemIds) {
      const item = await ctx.db.get("items", itemId);
      if (item) {
        await recordEvidence(ctx, item, {
          outcome: correct ? "correct" : "incorrect",
          source: "card:drill",
          detail: given,
        });
      }
    }
    return null;
  },
});

// One item's details (its forms tables) for the miss view.
export const itemDetails = query({
  args: { itemId: v.id("items") },
  handler: async (ctx, { itemId }) => {
    const item = await ctx.db.get("items", itemId);
    if (item === null) return null;
    await requireProfile(ctx, item.profileId);
    return { _id: item._id, text: item.text, notes: item.notes ?? null, tables: item.details?.tables ?? [] };
  },
});
