import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { MAX_LESSONS_PER_UNIT } from "./scope";

// Order of units in a profile and of lessons in a unit.
//
// A profile lists its own units (`units.order`) and units shared with it
// (`unitShares.order`, the member's own placement) in one sequence: both
// orders share a number space per profile. Shares placed before ordering
// existed have no order and come last. Lesson order (`lessons.order`) belongs
// to the unit, so it's the same for every member.

export const MAX_UNITS = 100;

export type ProfileUnit = { unit: Doc<"units">; share: Doc<"unitShares"> | null };

export async function profileUnits(ctx: QueryCtx, profileId: Id<"profiles">): Promise<ProfileUnit[]> {
  const own = await ctx.db
    .query("units")
    .withIndex("by_profileId_and_order", (q) => q.eq("profileId", profileId))
    .take(MAX_UNITS);
  const shares = await ctx.db
    .query("unitShares")
    .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
    .take(MAX_UNITS);
  const rows: (ProfileUnit & { order: number })[] = own.map((unit) => ({ unit, share: null, order: unit.order }));
  for (const share of shares) {
    const unit = await ctx.db.get("units", share.unitId);
    if (unit) rows.push({ unit, share, order: share.order ?? Infinity });
  }
  // Stable: ties keep own-before-shared and creation order.
  return rows.sort((a, b) => a.order - b.order).map(({ unit, share }) => ({ unit, share }));
}

// Order for a unit added at the end of the profile's list.
export async function nextUnitOrder(ctx: QueryCtx, profileId: Id<"profiles">) {
  let max = 0;
  for (const { unit, share } of await profileUnits(ctx, profileId)) {
    const order = share ? share.order : unit.order;
    if (order !== undefined) max = Math.max(max, order);
  }
  return max + 1;
}

const clampIndex = (index: number, length: number) => Math.max(0, Math.min(length - 1, Math.floor(index)));

function moveTo<T>(list: T[], from: number, to: number) {
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(clampIndex(to, list.length), 0, moved);
  return next;
}

// Moves the unit to `index` (0-based) in the profile's list and renumbers it.
export async function moveUnitInProfile(
  ctx: MutationCtx,
  profileId: Id<"profiles">,
  unitId: Id<"units">,
  index: number,
) {
  const rows = await profileUnits(ctx, profileId);
  const from = rows.findIndex((row) => row.unit._id === unitId);
  if (from === -1) throw new Error("Unit not found");
  const next = moveTo(rows, from, index);
  for (const [i, { unit, share }] of next.entries()) {
    const order = i + 1;
    if (share) {
      if (share.order !== order) await ctx.db.patch("unitShares", share._id, { order });
    } else if (unit.order !== order) {
      await ctx.db.patch("units", unit._id, { order });
    }
  }
}

// Moves the lesson to `index` (0-based) within its unit and renumbers it.
export async function moveLessonInUnit(ctx: MutationCtx, lesson: Doc<"lessons">, index: number) {
  const lessons = await ctx.db
    .query("lessons")
    .withIndex("by_unitId_and_order", (q) => q.eq("unitId", lesson.unitId))
    .take(MAX_LESSONS_PER_UNIT);
  const from = lessons.findIndex((l) => l._id === lesson._id);
  if (from === -1) throw new Error("Lesson not found");
  for (const [i, l] of moveTo(lessons, from, index).entries()) {
    if (l.order !== i + 1) await ctx.db.patch("lessons", l._id, { order: i + 1 });
  }
}
