import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { cardProblem } from "./ai/lessonContent";
import { requireItem, requireProfile } from "./lib/auth";
import { deleteCardStats, presentStats, profileCardStats } from "./lib/cardStats";
import { cardEditTarget, scheduleSyncForItems, sourceIfEditable } from "./sharing";
import { insertCard } from "./units";

// Viewing and editing cards, shared by the app (item list, practice modes),
// the coach's card fixes and the MCP server. Edits to a member's copy of a
// shared unit's card go to the owner's card and are synced to everyone;
// viewers can't change shared cards.

const MAX_CARDS_SCANNED = 5000;

export function acceptedWith(answer: string, accepted: string[]) {
  return [...new Set([answer, ...accepted.map((a) => a.trim()).filter((a) => a !== "")])];
}

export type CardChange = {
  prompt?: string;
  cue?: string;
  answer?: string;
  accepted?: string[];
  itemIds?: Id<"items">[];
};

// Applies a change to a card that may be edited (already resolved with
// cardEditTarget). Returns a problem description instead of saving when the
// result would be an invalid card.
export async function changeCard(ctx: MutationCtx, card: Doc<"cards">, change: CardChange) {
  const prompt = change.prompt?.trim() ?? card.prompt;
  const answer = change.answer?.trim() ?? card.answer;
  const problem = cardProblem({ kind: card.kind, prompt, answer });
  if (problem) return { problem };
  // A replaced answer was probably wrong, so it stops being accepted.
  const accepted = change.accepted ?? card.accepted.filter((a) => a !== card.answer);
  await ctx.db.patch("cards", card._id, {
    prompt,
    answer,
    accepted: acceptedWith(answer, accepted),
    ...(change.cue !== undefined && { cue: change.cue.trim() || undefined }),
    ...(change.itemIds && { itemIds: change.itemIds }),
  });
  const updated = (await ctx.db.get("cards", card._id))!;
  await scheduleSyncForItems(ctx, [...new Set([...card.itemIds, ...updated.itemIds])]);
  return { card: updated };
}

export async function deleteCard(ctx: MutationCtx, card: Doc<"cards">) {
  await deleteCardStats(ctx, card._id);
  await ctx.db.delete("cards", card._id);
  await scheduleSyncForItems(ctx, card.itemIds);
}

// A new card for an item (the owner's item behind a copy the learner may
// edit there). Null when the profile already has the same card.
export async function addCardForItem(
  ctx: MutationCtx,
  item: Doc<"items">,
  card: { kind: "meaning" | "form"; prompt: string; cue?: string; answer: string; accepted?: string[] },
) {
  const target = await sourceIfEditable(ctx, item);
  const prompt = card.prompt.trim();
  const answer = card.answer.trim();
  const problem = cardProblem({ kind: card.kind, prompt, answer });
  if (problem) return { problem };
  const cardId = await insertCard(ctx, target.profileId, {
    itemIds: [target._id],
    kind: card.kind,
    prompt,
    cue: card.cue?.trim() || undefined,
    answer,
    accepted: acceptedWith(answer, card.accepted ?? []),
  });
  if (cardId === null) return { duplicate: true as const };
  await scheduleSyncForItems(ctx, [target._id]);
  return { cardId };
}

export async function profileCards(ctx: QueryCtx, profileId: Id<"profiles">) {
  return await ctx.db
    .query("cards")
    .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
    .take(MAX_CARDS_SCANNED);
}

// The learner's card and where an edit to it goes (null: view only).
async function ownCardForEdit(ctx: QueryCtx, cardId: Id<"cards">) {
  const card = await ctx.db.get("cards", cardId);
  if (card === null) throw new ConvexError("notFound");
  await requireProfile(ctx, card.profileId);
  const target = await cardEditTarget(ctx, card);
  if (target === null) throw new ConvexError("viewOnly");
  return target;
}

// ---- Public functions ------------------------------------------------------

// Every card that practises an item, with how the learner does on each.
export const forItem = query({
  args: { itemId: v.id("items") },
  handler: async (ctx, { itemId }) => {
    const item = await requireItem(ctx, itemId);
    const cards = (await profileCards(ctx, item.profileId)).filter((card) => card.itemIds.includes(itemId));
    const stats = await profileCardStats(ctx, item.profileId);
    const result = [];
    for (const card of cards) {
      result.push({
        _id: card._id,
        kind: card.kind,
        prompt: card.prompt,
        cue: card.cue ?? null,
        answer: card.answer,
        accepted: card.accepted,
        itemIds: card.itemIds,
        editable: (await cardEditTarget(ctx, card)) !== null,
        stats: presentStats(stats.get(card._id)),
      });
    }
    // Form cards first, in creation order (a verb's forms stay together).
    return result.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "form" ? -1 : 1));
  },
});

// One card, for editing it from a practice mode.
export const get = query({
  args: { cardId: v.id("cards") },
  handler: async (ctx, { cardId }) => {
    const card = await ctx.db.get("cards", cardId);
    if (card === null) return null;
    await requireProfile(ctx, card.profileId);
    return {
      _id: card._id,
      kind: card.kind,
      prompt: card.prompt,
      cue: card.cue ?? null,
      answer: card.answer,
      accepted: card.accepted,
      itemIds: card.itemIds,
      editable: (await cardEditTarget(ctx, card)) !== null,
    };
  },
});

export const update = mutation({
  args: {
    cardId: v.id("cards"),
    prompt: v.optional(v.string()),
    cue: v.optional(v.string()),
    answer: v.optional(v.string()),
    accepted: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { cardId, ...change }) => {
    const target = await ownCardForEdit(ctx, cardId);
    const result = await changeCard(ctx, target, change);
    if ("problem" in result) throw new ConvexError("invalid");
    return null;
  },
});

export const remove = mutation({
  args: { cardId: v.id("cards") },
  handler: async (ctx, { cardId }) => {
    await deleteCard(ctx, await ownCardForEdit(ctx, cardId));
    return null;
  },
});

export const add = mutation({
  args: {
    itemId: v.id("items"),
    kind: v.union(v.literal("meaning"), v.literal("form")),
    prompt: v.string(),
    cue: v.optional(v.string()),
    answer: v.string(),
    accepted: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { itemId, ...card }) => {
    const item = await requireItem(ctx, itemId);
    const result = await addCardForItem(ctx, item, card);
    if ("problem" in result) throw new ConvexError("invalid");
    if ("duplicate" in result) throw new ConvexError("duplicate");
    return result.cardId;
  },
});
