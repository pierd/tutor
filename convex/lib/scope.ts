import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { v } from "convex/values";

// What a practice mode covers: one lesson, a whole unit, or (neither)
// Everything. Readings and exercises store the scope they were made for.
// Units can be shared (see convex/sharing.ts), so access to a lesson or unit
// goes through the profile's role in its unit.

export const MAX_LESSONS_PER_UNIT = 100;
const MAX_ITEMS_PER_LESSON = 500;
export const MAX_SHARES_PER_UNIT = 50;

export type Role = "owner" | "editor" | "viewer";
export const canEdit = (role: Role | null) => role === "owner" || role === "editor";

export async function unitShares(ctx: QueryCtx, unitId: Id<"units">) {
  return await ctx.db
    .query("unitShares")
    .withIndex("by_unitId", (q) => q.eq("unitId", unitId))
    .take(MAX_SHARES_PER_UNIT);
}

// The profile's role in the unit: owner (the unit's own profile), the role
// it was shared with, or null.
export async function unitRole(ctx: QueryCtx, unit: Doc<"units">, profileId: Id<"profiles">): Promise<Role | null> {
  if (unit.profileId === profileId) return "owner";
  const share = (await unitShares(ctx, unit._id)).find((s) => s.profileId === profileId);
  return share?.role ?? null;
}

// Where a user meets a unit: the profile it lives in for them and their role.
export async function userUnitAccess(ctx: QueryCtx, userId: Id<"users">, unit: Doc<"units">) {
  const owner = await ctx.db.get("profiles", unit.profileId);
  if (owner?.userId === userId) return { profileId: owner._id, role: "owner" as Role };
  const share = (await unitShares(ctx, unit._id)).find((s) => s.userId === userId);
  return share?.profileId ? { profileId: share.profileId, role: share.role as Role } : null;
}

// The owner's profile plus every member profile the unit shows up in.
export async function memberProfileIds(ctx: QueryCtx, unit: Doc<"units">) {
  const shared = (await unitShares(ctx, unit._id)).flatMap((s) => (s.profileId ? [s.profileId] : []));
  return [unit.profileId, ...shared];
}

// The lesson's items in the given profile: the owner's own, or a member's
// copies of them.
export async function lessonItemIds(ctx: QueryCtx, lessonId: Id<"lessons">, profileId: Id<"profiles">) {
  const links = await ctx.db
    .query("lessonItems")
    .withIndex("by_lessonId_and_profileId", (q) => q.eq("lessonId", lessonId).eq("profileId", profileId))
    .take(MAX_ITEMS_PER_LESSON);
  return links.map((link) => link.itemId);
}

// The distinct items of all a unit's lessons, in lesson order.
export async function unitItemIds(ctx: QueryCtx, unitId: Id<"units">, profileId: Id<"profiles">) {
  const lessons = await ctx.db
    .query("lessons")
    .withIndex("by_unitId_and_order", (q) => q.eq("unitId", unitId))
    .take(MAX_LESSONS_PER_UNIT);
  const ids = new Set<Id<"items">>();
  for (const lesson of lessons) for (const id of await lessonItemIds(ctx, lesson._id, profileId)) ids.add(id);
  return [...ids];
}

export const scopeArgs = { lessonId: v.optional(v.id("lessons")), unitId: v.optional(v.id("units")) };
export type Scope = { lessonId?: Id<"lessons">; unitId?: Id<"units"> };

export const sameScope = (row: Scope, scope: Scope) =>
  row.lessonId === scope.lessonId && row.unitId === scope.unitId;

// The unit a lesson or unit scope belongs to, or null for Everything.
// Throws when the profile has no access to it.
export async function scopeUnit(ctx: QueryCtx, profileId: Id<"profiles">, { lessonId, unitId }: Scope) {
  if (lessonId) {
    const lesson = await ctx.db.get("lessons", lessonId);
    const unit = lesson && (await ctx.db.get("units", lesson.unitId));
    if (!unit || (await unitRole(ctx, unit, profileId)) === null) throw new Error("Lesson not found");
    return unit;
  }
  if (unitId) {
    const unit = await ctx.db.get("units", unitId);
    if (unit === null || (await unitRole(ctx, unit, profileId)) === null) throw new Error("Unit not found");
    return unit;
  }
  return null;
}

// The item ids in scope for the profile, or null for Everything. Throws when
// the profile has no access to the lesson or unit.
export async function scopeItemIds(ctx: QueryCtx, profileId: Id<"profiles">, scope: Scope) {
  const unit = await scopeUnit(ctx, profileId, scope);
  if (unit === null) return null;
  if (scope.lessonId) return await lessonItemIds(ctx, scope.lessonId, profileId);
  return await unitItemIds(ctx, unit._id, profileId);
}

// Profiles whose generated content (readings, sentences) the profile sees in
// this scope: everyone in a shared unit, otherwise just itself.
export async function scopeContentProfiles(ctx: QueryCtx, profileId: Id<"profiles">, scope: Scope) {
  const unit = await scopeUnit(ctx, profileId, scope);
  return unit ? await memberProfileIds(ctx, unit) : [profileId];
}

// Title of the lesson or unit in scope, for AI prompts.
export async function scopeTitle(ctx: QueryCtx, { lessonId, unitId }: Scope) {
  if (lessonId) return (await ctx.db.get("lessons", lessonId))?.title;
  if (unitId) return (await ctx.db.get("units", unitId))?.title;
  return undefined;
}

export function displayName(user: Doc<"users"> | null) {
  return user?.name?.trim() || user?.email || "?";
}

// The profile's role in the lesson's unit, or null.
export async function lessonRole(ctx: QueryCtx, lesson: Doc<"lessons">, profileId: Id<"profiles">) {
  const unit = await ctx.db.get("units", lesson.unitId);
  return unit ? await unitRole(ctx, unit, profileId) : null;
}

// Whether the profile may change content of a shared unit that contains
// this (owner's) item.
export async function canEditSourceItem(ctx: QueryCtx, source: Doc<"items">, profileId: Id<"profiles">) {
  const links = await ctx.db
    .query("lessonItems")
    .withIndex("by_itemId", (q) => q.eq("itemId", source._id))
    .take(50);
  for (const link of links) {
    if (link.profileId !== source.profileId) continue;
    const lesson = await ctx.db.get("lessons", link.lessonId);
    if (lesson && canEdit(await lessonRole(ctx, lesson, profileId))) return true;
  }
  return false;
}

// Names of the users behind profiles, for "by …" labels on shared content.
export function authorNames(ctx: QueryCtx) {
  const cache = new Map<Id<"profiles">, Promise<string>>();
  return (profileId: Id<"profiles">) => {
    if (!cache.has(profileId)) {
      cache.set(
        profileId,
        (async () => {
          const profile = await ctx.db.get("profiles", profileId);
          return displayName(profile && (await ctx.db.get("users", profile.userId)));
        })(),
      );
    }
    return cache.get(profileId)!;
  };
}
