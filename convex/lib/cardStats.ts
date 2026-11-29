import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

// Per-card answer stats (`cardStats` table). Card ids are per profile (a
// member of a shared unit answers their own copies), so a card has at most
// one row.

const MAX_STATS_SCANNED = 5000;

async function rowFor(ctx: QueryCtx, cardId: Id<"cards">) {
  return await ctx.db
    .query("cardStats")
    .withIndex("by_cardId", (q) => q.eq("cardId", cardId))
    .first();
}

export async function recordCardAnswer(ctx: MutationCtx, card: Doc<"cards">, correct: boolean, now: number) {
  const row = await rowFor(ctx, card._id);
  const next = {
    correct: (row?.correct ?? 0) + (correct ? 1 : 0),
    incorrect: (row?.incorrect ?? 0) + (correct ? 0 : 1),
    streak: correct ? (row?.streak ?? 0) + 1 : 0,
    lastAnsweredAt: now,
    lastCorrectAt: correct ? now : row?.lastCorrectAt,
  };
  if (row) await ctx.db.patch("cardStats", row._id, next);
  else await ctx.db.insert("cardStats", { profileId: card.profileId, cardId: card._id, ...next });
}

export async function deleteCardStats(ctx: MutationCtx, cardId: Id<"cards">) {
  const rows = await ctx.db
    .query("cardStats")
    .withIndex("by_cardId", (q) => q.eq("cardId", cardId))
    .take(10);
  for (const row of rows) await ctx.db.delete("cardStats", row._id);
}

// Every stats row of a profile, by card.
export async function profileCardStats(ctx: QueryCtx, profileId: Id<"profiles">) {
  const rows = await ctx.db
    .query("cardStats")
    .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
    .take(MAX_STATS_SCANNED);
  return new Map(rows.map((row) => [row.cardId, row]));
}

export function presentStats(row: Doc<"cardStats"> | undefined | null) {
  if (!row) return null;
  return {
    correct: row.correct,
    incorrect: row.incorrect,
    streak: row.streak,
    lastCorrectAt: row.lastCorrectAt ?? null,
  };
}
