import { deleteCardStats } from "./lib/cardStats";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ConvexError, v, type Infer } from "convex/values";
import { hasAccess, requireUserId } from "./lib/auth";
import { normalizeEmail } from "./lib/accounts";
import { initialState } from "./lib/srs";
import { nextUnitOrder } from "./lib/order";
import {
  canEditSourceItem,
  displayName,
  lessonItemIds,
  MAX_LESSONS_PER_UNIT,
  unitShares,
  userUnitAccess,
} from "./lib/scope";

// Sharing a unit with other users. The unit, its lessons and their study
// notes stay single rows owned by the owner's profile; what holds progress
// (items, and the cards that credit them) is per profile, so every member
// gets copies in their own profile, linked to the shared lessons through
// their own `lessonItems` rows. `syncMember` keeps those copies in line with
// the owner's content, in steps (units can have thousands of cards); anything
// that changes a shared unit's content calls `scheduleSync` /
// `scheduleSyncForItems`. Edits by editors are made on the
// owner's content, never on their copies.

const MAX_CARDS_SCANNED = 5000;
const MAX_PROFILES = 50;
// A sync runs in steps so each transaction stays well inside Convex's limits
// (4096 reads): lesson links a few hundred items at a time, then the owner's
// cards and the member's cards a page at a time.
const SYNC_ITEMS_PER_STEP = 300;
const SYNC_CARDS_PER_STEP = 200;
const SYNC_CLEANUP_PER_STEP = 400;
// A sync asked for this recently and not started yet covers new changes too.
const SYNC_DEDUPE_MS = 5 * 60_000;

const roleValidator = v.union(v.literal("viewer"), v.literal("editor"));

const syncStepValidator = v.union(
  v.object({ phase: v.literal("lessons"), index: v.number() }),
  v.object({ phase: v.literal("cards"), cursor: v.union(v.string(), v.null()) }),
  v.object({ phase: v.literal("cleanup"), cursor: v.union(v.string(), v.null()) }),
);
export type SyncStep = Infer<typeof syncStepValidator>;

// ---- Keeping members' copies in sync ----------------------------------------

export async function scheduleSync(ctx: MutationCtx, unitId: Id<"units">) {
  const now = Date.now();
  for (const share of await unitShares(ctx, unitId)) {
    if (!share.profileId) continue;
    if (share.syncRequestedAt !== undefined && now - share.syncRequestedAt < SYNC_DEDUPE_MS) continue;
    await startSync(ctx, share._id, unitId, share.profileId);
  }
}

async function startSync(ctx: MutationCtx, shareId: Id<"unitShares">, unitId: Id<"units">, profileId: Id<"profiles">) {
  await ctx.db.patch("unitShares", shareId, { syncRequestedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.sharing.syncMember, { unitId, profileId });
}

// After the owner's items changed (details, gloss…): sync every shared unit
// they're in.
export async function scheduleSyncForItems(ctx: MutationCtx, itemIds: Id<"items">[]) {
  const unitIds = new Set<Id<"units">>();
  for (const itemId of new Set(itemIds)) {
    const links = await ctx.db
      .query("lessonItems")
      .withIndex("by_itemId", (q) => q.eq("itemId", itemId))
      .take(50);
    for (const link of links) {
      const lesson = await ctx.db.get("lessons", link.lessonId);
      if (lesson && lesson.profileId === link.profileId) unitIds.add(lesson.unitId);
    }
  }
  for (const unitId of unitIds) await scheduleSync(ctx, unitId);
}

// Where an edit to a profile's item should go. A copy from a shared unit the
// profile edits: the owner's item (then synced to everyone). A copy the
// profile can't edit at the source: the copy itself, which stops following
// the source so the learner's change sticks. Anything else: the item.
export async function itemEditTarget(ctx: MutationCtx, item: Doc<"items">) {
  if (!item.sourceItemId) return item;
  const source = await ctx.db.get("items", item.sourceItemId);
  if (source && (await canEditSourceItem(ctx, source, item.profileId))) return source;
  await ctx.db.patch("items", item._id, { sourceItemId: undefined });
  return item;
}

// The owner's item behind a member's copy, when the member may edit it there;
// otherwise the item itself. No side effects.
export async function sourceIfEditable(ctx: QueryCtx, item: Doc<"items">) {
  if (!item.sourceItemId) return item;
  const source = await ctx.db.get("items", item.sourceItemId);
  return source && (await canEditSourceItem(ctx, source, item.profileId)) ? source : item;
}

// Where a change to a profile's card goes: the owner's card behind a copy
// (null if the profile can't edit it there), or the card itself.
export async function cardEditTarget(ctx: QueryCtx, card: Doc<"cards">) {
  if (!card.sourceCardId) return card;
  const source = await ctx.db.get("cards", card.sourceCardId);
  if (source === null) return card;
  for (const itemId of source.itemIds) {
    const item = await ctx.db.get("items", itemId);
    if (item && (await canEditSourceItem(ctx, item, card.profileId))) return source;
  }
  return null;
}

// Patches an item's content through itemEditTarget and syncs it to the
// members of any shared unit it's in.
export async function editItem(ctx: MutationCtx, item: Doc<"items">, patch: Partial<Doc<"items">>) {
  const target = await itemEditTarget(ctx, item);
  await ctx.db.patch("items", target._id, patch);
  await scheduleSyncForItems(ctx, [target._id]);
  return target._id;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// The member's item for a source item: their existing one with the same
// kind and key (so progress they already have counts), or a new copy.
// Copies follow the source's content; items the member had keep theirs and
// only gain details they lack.
async function mirrorItem(ctx: MutationCtx, profileId: Id<"profiles">, source: Doc<"items">) {
  const existing = await ctx.db
    .query("items")
    .withIndex("by_profileId_and_kind_and_key", (q) =>
      q.eq("profileId", profileId).eq("kind", source.kind).eq("key", source.key),
    )
    .unique();
  const content = {
    text: source.text,
    ...(source.gloss !== undefined && { gloss: source.gloss }),
    ...(source.notes !== undefined && { notes: source.notes }),
    ...(source.details !== undefined && { details: source.details }),
  };
  if (existing === null) {
    return await ctx.db.insert("items", {
      profileId,
      kind: source.kind,
      key: source.key,
      ...content,
      suspended: false,
      sourceItemId: source._id,
      ...initialState(Date.now()),
    });
  }
  if (existing.sourceItemId === source._id) {
    const changed = (Object.keys(content) as (keyof typeof content)[]).some((k) => !sameJson(existing[k], content[k]));
    if (changed) await ctx.db.patch("items", existing._id, content);
  } else if (!existing.details && source.details) {
    await ctx.db.patch("items", existing._id, { details: source.details });
  }
  return existing._id;
}

async function hasSameCard(ctx: MutationCtx, profileId: Id<"profiles">, card: Doc<"cards">) {
  const same = await ctx.db
    .query("cards")
    .withIndex("by_profileId_and_prompt", (q) => q.eq("profileId", profileId).eq("prompt", card.prompt))
    .take(20);
  return same.some((c) => c.cue === card.cue && c.answer === card.answer);
}

async function unitLessons(ctx: MutationCtx, unitId: Id<"units">) {
  return await ctx.db
    .query("lessons")
    .withIndex("by_unitId_and_order", (q) => q.eq("unitId", unitId))
    .take(MAX_LESSONS_PER_UNIT);
}

// Removes a profile's links to the lessons (its items and their progress stay).
async function unlinkProfile(ctx: MutationCtx, lessons: Doc<"lessons">[], profileId: Id<"profiles">) {
  for (const lesson of lessons) {
    if (lesson.profileId === profileId) continue;
    const links = await ctx.db
      .query("lessonItems")
      .withIndex("by_lessonId_and_profileId", (q) => q.eq("lessonId", lesson._id).eq("profileId", profileId))
      .take(1000);
    for (const link of links) await ctx.db.delete("lessonItems", link._id);
  }
}

// Every member link to a lesson, e.g. before it moves to another unit.
export async function unlinkMembers(ctx: MutationCtx, lesson: Doc<"lessons">) {
  const links = await ctx.db
    .query("lessonItems")
    .withIndex("by_lessonId_and_itemId", (q) => q.eq("lessonId", lesson._id))
    .take(5000);
  for (const link of links) if (link.profileId !== lesson.profileId) await ctx.db.delete("lessonItems", link._id);
}

// The member's copy of a source item (see mirrorItem), memoized per step.
function copier(ctx: MutationCtx, profileId: Id<"profiles">) {
  const copies = new Map<Id<"items">, Id<"items"> | null>();
  return async (sourceId: Id<"items">) => {
    if (!copies.has(sourceId)) {
      const source = await ctx.db.get("items", sourceId);
      copies.set(sourceId, source ? await mirrorItem(ctx, profileId, source) : null);
    }
    return copies.get(sourceId)!;
  };
}
type CopyOf = ReturnType<typeof copier>;

// A member's links to a lesson: exactly the copies of the owner's items.
async function syncLessonLinks(
  ctx: MutationCtx,
  ownerProfileId: Id<"profiles">,
  lessonId: Id<"lessons">,
  profileId: Id<"profiles">,
  copyOf: CopyOf,
) {
  const sourceIds = await lessonItemIds(ctx, lessonId, ownerProfileId);
  const wanted = new Set<Id<"items">>();
  for (const sourceId of sourceIds) {
    const copy = await copyOf(sourceId);
    if (copy) wanted.add(copy);
  }
  const links = await ctx.db
    .query("lessonItems")
    .withIndex("by_lessonId_and_profileId", (q) => q.eq("lessonId", lessonId).eq("profileId", profileId))
    .take(1000);
  for (const link of links) {
    if (!wanted.delete(link.itemId)) await ctx.db.delete("lessonItems", link._id);
  }
  for (const itemId of wanted) await ctx.db.insert("lessonItems", { profileId, lessonId, itemId });
  return sourceIds;
}

// A synced copy of one of the owner's cards, unless the member already had
// the same card.
async function syncCard(ctx: MutationCtx, profileId: Id<"profiles">, card: Doc<"cards">, copyOf: CopyOf) {
  const itemIds = (await Promise.all(card.itemIds.map(copyOf))).filter((id): id is Id<"items"> => id !== null);
  const fields = {
    itemIds,
    kind: card.kind,
    prompt: card.prompt,
    cue: card.cue,
    answer: card.answer,
    accepted: card.accepted,
  };
  const copy = await ctx.db
    .query("cards")
    .withIndex("by_profileId_and_sourceCardId", (q) => q.eq("profileId", profileId).eq("sourceCardId", card._id))
    .first();
  if (copy) {
    const changed = (Object.keys(fields) as (keyof typeof fields)[]).some((k) => !sameJson(copy[k], fields[k]));
    if (changed) await ctx.db.patch("cards", copy._id, fields);
  } else if (!(await hasSameCard(ctx, profileId, card))) {
    await ctx.db.insert("cards", { profileId, ...fields, sourceCardId: card._id });
  }
}

// One step of bringing a member profile's copies of the unit up to date (or
// removing its links if it's no longer a member); schedules the next step.
// Returns the next step, or null when done (tests drive the steps).
export const syncMember = internalMutation({
  args: { unitId: v.id("units"), profileId: v.id("profiles"), step: v.optional(syncStepValidator) },
  handler: async (ctx, { unitId, profileId, step }): Promise<SyncStep | null> => {
    const next = await syncStep(ctx, unitId, profileId, step ?? { phase: "lessons", index: 0 });
    if (next) await ctx.scheduler.runAfter(0, internal.sharing.syncMember, { unitId, profileId, step: next });
    return next;
  },
});

async function syncStep(
  ctx: MutationCtx,
  unitId: Id<"units">,
  profileId: Id<"profiles">,
  step: SyncStep,
): Promise<SyncStep | null> {
  const unit = await ctx.db.get("units", unitId);
  const lessons = unit ? await unitLessons(ctx, unitId) : [];
  const share = unit && (await unitShares(ctx, unitId)).find((s) => s.profileId === profileId);
  if (!unit || !share) {
    await unlinkProfile(ctx, lessons, profileId);
    return null;
  }

  if (step.phase === "lessons") {
    // From here on, new changes need a new sync.
    if (step.index === 0 && share.syncRequestedAt !== undefined) {
      await ctx.db.patch("unitShares", share._id, { syncRequestedAt: undefined });
    }
    const copyOf = copier(ctx, profileId);
    let index = step.index;
    let items = 0;
    while (index < lessons.length && items < SYNC_ITEMS_PER_STEP) {
      items += (await syncLessonLinks(ctx, unit.profileId, lessons[index]._id, profileId, copyOf)).length;
      index++;
    }
    return index < lessons.length ? { phase: "lessons", index } : { phase: "cards", cursor: null };
  }

  if (step.phase === "cards") {
    // A page of the owner's cards; those for the unit's items get copies.
    const sources = new Set<Id<"items">>();
    for (const lesson of lessons) {
      for (const id of await lessonItemIds(ctx, lesson._id, unit.profileId)) sources.add(id);
    }
    const page = await ctx.db
      .query("cards")
      .withIndex("by_profileId", (q) => q.eq("profileId", unit.profileId))
      .paginate({ cursor: step.cursor, numItems: SYNC_CARDS_PER_STEP });
    const copyOf = copier(ctx, profileId);
    for (const card of page.page) {
      if (card.itemIds.some((id) => sources.has(id))) await syncCard(ctx, profileId, card, copyOf);
    }
    return page.isDone ? { phase: "cleanup", cursor: null } : { phase: "cards", cursor: page.continueCursor };
  }

  // Copies of cards the owner (or an editor) deleted.
  const page = await ctx.db
    .query("cards")
    .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
    .paginate({ cursor: step.cursor, numItems: SYNC_CLEANUP_PER_STEP });
  for (const card of page.page) {
    if (card.sourceCardId && (await ctx.db.get("cards", card.sourceCardId)) === null) {
      await deleteCardStats(ctx, card._id);
      await ctx.db.delete("cards", card._id);
    }
  }
  return page.isDone ? null : { phase: "cleanup", cursor: page.continueCursor };
}

// Syncs one lesson for a member at once (links and the cards for its items),
// for an editor who needs to see their copies right after a change. The
// scheduled sync of the whole unit still follows.
export async function syncLessonNow(ctx: MutationCtx, lessonId: Id<"lessons">, profileId: Id<"profiles">) {
  const lesson = await ctx.db.get("lessons", lessonId);
  const unit = lesson && (await ctx.db.get("units", lesson.unitId));
  if (!lesson || !unit || unit.profileId === profileId) return;
  if (!(await unitShares(ctx, unit._id)).some((s) => s.profileId === profileId)) return;
  const copyOf = copier(ctx, profileId);
  const sources = new Set(await syncLessonLinks(ctx, unit.profileId, lessonId, profileId, copyOf));
  const ownerCards = await ctx.db
    .query("cards")
    .withIndex("by_profileId", (q) => q.eq("profileId", unit.profileId))
    .take(MAX_CARDS_SCANNED);
  for (const card of ownerCards) {
    if (card.itemIds.some((id) => sources.has(id))) await syncCard(ctx, profileId, card, copyOf);
  }
}

// ---- Who a unit is shared with ----------------------------------------------

// Where a shared unit can live for its recipient: their profiles with the
// owner's language pair. With exactly one it goes there automatically; with
// several the recipient picks (`pendingForMe` + `place`) and can move it later.
async function matchingProfiles(ctx: QueryCtx, userId: Id<"users">, unit: Doc<"units">) {
  const owner = await ctx.db.get("profiles", unit.profileId);
  if (owner === null) return [];
  const profiles = await ctx.db
    .query("profiles")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .take(MAX_PROFILES);
  return profiles.filter((p) => p.baseLang === owner.baseLang && p.targetLang === owner.targetLang);
}

async function attach(ctx: MutationCtx, share: Doc<"unitShares">, profileId: Id<"profiles">) {
  if (share.profileId === profileId) return;
  if (share.profileId) await unlinkProfile(ctx, await unitLessons(ctx, share.unitId), share.profileId);
  await ctx.db.patch("unitShares", share._id, { profileId, order: await nextUnitOrder(ctx, profileId) });
  await startSync(ctx, share._id, share.unitId, profileId);
}

// A new profile picks up units waiting for its language pair, if it's the
// user's only profile for that pair (otherwise they're still choosing).
export async function attachPendingShares(ctx: MutationCtx, profile: Doc<"profiles">) {
  const shares = await ctx.db
    .query("unitShares")
    .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
    .take(200);
  for (const share of shares) {
    if (share.profileId) continue;
    const unit = await ctx.db.get("units", share.unitId);
    if (unit === null) continue;
    const matching = await matchingProfiles(ctx, profile.userId, unit);
    if (matching.length === 1 && matching[0]._id === profile._id) await attach(ctx, share, profile._id);
  }
}

// Units shared with the user that wait for them to pick one of several
// matching profiles.
export const pendingForMe = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const shares = await ctx.db
      .query("unitShares")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(200);
    const result = [];
    for (const share of shares) {
      if (share.profileId) continue;
      const unit = await ctx.db.get("units", share.unitId);
      if (unit === null) continue;
      const profiles = await matchingProfiles(ctx, userId, unit);
      if (profiles.length === 0) continue;
      const owner = await ctx.db.get("profiles", unit.profileId);
      result.push({
        shareId: share._id,
        unitTitle: unit.title,
        role: share.role,
        ownerName: displayName(owner && (await ctx.db.get("users", owner.userId))),
        profileIds: profiles.map((p) => p._id),
      });
    }
    return result;
  },
});

// The recipient puts a shared unit in one of their matching profiles, or
// moves it there (their progress on its items stays in the old profile).
export const place = mutation({
  args: { shareId: v.id("unitShares"), profileId: v.id("profiles") },
  handler: async (ctx, { shareId, profileId }) => {
    const userId = await requireUserId(ctx);
    const share = await ctx.db.get("unitShares", shareId);
    if (share === null || share.userId !== userId) throw new Error("Share not found");
    const unit = await ctx.db.get("units", share.unitId);
    const matching = unit ? await matchingProfiles(ctx, userId, unit) : [];
    if (!matching.some((p) => p._id === profileId)) throw new Error("That profile can't take this unit");
    await attach(ctx, share, profileId);
    return null;
  },
});

async function requireOwnedUnit(ctx: MutationCtx, unitId: Id<"units">) {
  const userId = await requireUserId(ctx);
  const unit = await ctx.db.get("units", unitId);
  const owner = unit && (await ctx.db.get("profiles", unit.profileId));
  if (!unit || !owner || owner.userId !== userId) throw new Error("Only the unit's owner can share it");
  return { userId, unit, owner };
}

// Sharing details for whoever can see the unit: the owner gets the members,
// a member gets the owner and their own role.
export const forUnit = query({
  args: { unitId: v.id("units") },
  handler: async (ctx, { unitId }) => {
    const userId = await requireUserId(ctx);
    const unit = await ctx.db.get("units", unitId);
    if (unit === null) return null;
    const access = await userUnitAccess(ctx, userId, unit);
    if (access === null) return null;
    const owner = await ctx.db.get("profiles", unit.profileId);
    const shares = await unitShares(ctx, unitId);
    if (access.role !== "owner") {
      const share = shares.find((s) => s.userId === userId)!;
      return {
        role: access.role,
        ownerName: displayName(owner && (await ctx.db.get("users", owner.userId))),
        shares: [],
        // Where it is for this member, and where else it could go.
        shareId: share._id,
        profileId: access.profileId,
        profileIds: (await matchingProfiles(ctx, userId, unit)).map((p) => p._id),
      };
    }
    return {
      role: access.role,
      ownerName: null,
      shareId: null,
      profileId: null,
      profileIds: [],
      shares: await Promise.all(
        shares.map(async (share) => {
          const user = await ctx.db.get("users", share.userId);
          const waiting = share.profileId === undefined;
          return {
            _id: share._id,
            name: displayName(user),
            email: user?.email ?? null,
            role: share.role,
            // Not in a profile yet: they have none with the unit's language
            // pair, or several and haven't picked one.
            pending: !waiting
              ? null
              : (await matchingProfiles(ctx, share.userId, unit)).length === 0
                ? ("noProfile" as const)
                : ("choosing" as const),
          };
        }),
      ),
    };
  },
});

export const share = mutation({
  args: { unitId: v.id("units"), email: v.string(), role: roleValidator },
  handler: async (ctx, { unitId, email, role }) => {
    const { userId, unit } = await requireOwnedUnit(ctx, unitId);
    const recipient = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    // Codes the client translates (src/lessons/ShareUnit.tsx).
    if (recipient === null || !(await hasAccess(ctx, recipient._id))) throw new ConvexError("noSuchUser");
    if (recipient._id === userId) throw new ConvexError("ownUnit");
    const shares = await unitShares(ctx, unitId);
    const existing = shares.find((s) => s.userId === recipient._id);
    if (existing) {
      await ctx.db.patch("unitShares", existing._id, { role });
      return existing._id;
    }
    const shareId = await ctx.db.insert("unitShares", { unitId, userId: recipient._id, role });
    const matching = await matchingProfiles(ctx, recipient._id, unit);
    if (matching.length === 1) await attach(ctx, (await ctx.db.get("unitShares", shareId))!, matching[0]._id);
    return shareId;
  },
});

export const setRole = mutation({
  args: { shareId: v.id("unitShares"), role: roleValidator },
  handler: async (ctx, { shareId, role }) => {
    const row = await ctx.db.get("unitShares", shareId);
    if (row === null) throw new Error("Share not found");
    await requireOwnedUnit(ctx, row.unitId);
    await ctx.db.patch("unitShares", shareId, { role });
    return null;
  },
});

// The owner stops sharing, or a member leaves. The member keeps their items
// and progress; the unit's lessons disappear from their profile.
export const remove = mutation({
  args: { shareId: v.id("unitShares") },
  handler: async (ctx, { shareId }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get("unitShares", shareId);
    if (row === null) return null;
    if (row.userId !== userId) await requireOwnedUnit(ctx, row.unitId);
    await ctx.db.delete("unitShares", shareId);
    if (row.profileId) await unlinkProfile(ctx, await unitLessons(ctx, row.unitId), row.profileId);
    return null;
  },
});

// For a member's "Leave" button, which doesn't know the share id.
export const leave = mutation({
  args: { unitId: v.id("units") },
  handler: async (ctx, { unitId }) => {
    const userId = await requireUserId(ctx);
    const row = (await unitShares(ctx, unitId)).find((s) => s.userId === userId);
    if (row === undefined) return null;
    await ctx.db.delete("unitShares", row._id);
    if (row.profileId) await unlinkProfile(ctx, await unitLessons(ctx, unitId), row.profileId);
    return null;
  },
});
