import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { v } from "convex/values";

// What a practice mode covers: one lesson, a whole unit, or (neither)
// Everything. Readings and exercises store the scope they were made for.

export const MAX_LESSONS_PER_UNIT = 100;
const MAX_ITEMS_PER_LESSON = 500;

export async function lessonItemIds(ctx: QueryCtx, lessonId: Id<"lessons">) {
  const links = await ctx.db
    .query("lessonItems")
    .withIndex("by_lessonId_and_itemId", (q) => q.eq("lessonId", lessonId))
    .take(MAX_ITEMS_PER_LESSON);
  return links.map((link) => link.itemId);
}

// The distinct items of all a unit's lessons, in lesson order.
export async function unitItemIds(ctx: QueryCtx, unitId: Id<"units">) {
  const lessons = await ctx.db
    .query("lessons")
    .withIndex("by_unitId_and_order", (q) => q.eq("unitId", unitId))
    .take(MAX_LESSONS_PER_UNIT);
  const ids = new Set<Id<"items">>();
  for (const lesson of lessons) for (const id of await lessonItemIds(ctx, lesson._id)) ids.add(id);
  return [...ids];
}

export const scopeArgs = { lessonId: v.optional(v.id("lessons")), unitId: v.optional(v.id("units")) };
export type Scope = { lessonId?: Id<"lessons">; unitId?: Id<"units"> };

export const sameScope = (row: Scope, scope: Scope) =>
  row.lessonId === scope.lessonId && row.unitId === scope.unitId;

// The item ids in scope, or null for Everything. Throws when the lesson or
// unit isn't the profile's.
export async function scopeItemIds(ctx: QueryCtx, profileId: Id<"profiles">, { lessonId, unitId }: Scope) {
  if (lessonId) {
    const lesson = await ctx.db.get("lessons", lessonId);
    if (lesson === null || lesson.profileId !== profileId) throw new Error("Lesson not found");
    return await lessonItemIds(ctx, lessonId);
  }
  if (unitId) {
    const unit = await ctx.db.get("units", unitId);
    if (unit === null || unit.profileId !== profileId) throw new Error("Unit not found");
    return await unitItemIds(ctx, unitId);
  }
  return null;
}

// Title of the lesson or unit in scope, for AI prompts.
export async function scopeTitle(ctx: QueryCtx, { lessonId, unitId }: Scope) {
  if (lessonId) return (await ctx.db.get("lessons", lessonId))?.title;
  if (unitId) return (await ctx.db.get("units", unitId))?.title;
  return undefined;
}
