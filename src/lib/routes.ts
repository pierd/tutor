// The app's URLs. Paths:
//   /                                   → redirects to the active profile
//   /p/<profileId>[/<mode>]             → Everything (optionally a practice mode)
//   /p/<profileId>/lessons/<lessonId>[/<mode>]
//   /p/<profileId>/units/<unitId>[/<mode>]  → everything in a unit
//   /profiles/new, /agents, /lab (admin), /wishlist (admin)

export type Mode = "flashcards" | "drill" | "say" | "reading" | "sentences" | "passiveCards" | "passiveStudy";

const MODE_SLUGS: Record<Mode, string> = {
  flashcards: "flashcards",
  drill: "drill",
  say: "say",
  reading: "reading",
  sentences: "sentences",
  passiveCards: "passive-cards",
  passiveStudy: "passive-study",
};

const modeFromSlug = (slug: string | undefined): Mode | undefined =>
  (Object.keys(MODE_SLUGS) as Mode[]).find((mode) => MODE_SLUGS[mode] === slug);

export type Route =
  | { kind: "home" }
  | { kind: "profile"; profileId: string; lessonId?: string; unitId?: string; mode?: Mode }
  | { kind: "newProfile" }
  | { kind: "agents" }
  | { kind: "lab" }
  | { kind: "wishlist" }
  | { kind: "notFound" };

export function parseRoute(path: string): Route {
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts.length === 0) return { kind: "home" };
  if (parts.length === 1) {
    if (parts[0] === "agents") return { kind: "agents" };
    if (parts[0] === "lab") return { kind: "lab" };
    if (parts[0] === "wishlist") return { kind: "wishlist" };
  }
  if (parts.length === 2 && parts[0] === "profiles" && parts[1] === "new") return { kind: "newProfile" };
  if (parts[0] === "p" && parts[1]) {
    const [, profileId, ...rest] = parts;
    if (rest.length === 0) return { kind: "profile", profileId };
    if (rest.length === 1 && modeFromSlug(rest[0])) return { kind: "profile", profileId, mode: modeFromSlug(rest[0]) };
    if ((rest[0] === "lessons" || rest[0] === "units") && rest[1] && rest.length <= 3) {
      const mode = modeFromSlug(rest[2]);
      if (rest[2] === undefined || mode) {
        const scope = rest[0] === "lessons" ? { lessonId: rest[1] } : { unitId: rest[1] };
        return { kind: "profile", profileId, ...scope, mode };
      }
    }
  }
  return { kind: "notFound" };
}

// A lesson or a unit; neither is Everything.
export type PathScope = { lessonId?: string; unitId?: string };

export function profilePath(profileId: string, scope: PathScope = {}, mode?: Mode): string {
  let path = `/p/${encodeURIComponent(profileId)}`;
  if (scope.lessonId) path += `/lessons/${encodeURIComponent(scope.lessonId)}`;
  else if (scope.unitId) path += `/units/${encodeURIComponent(scope.unitId)}`;
  if (mode) path += `/${MODE_SLUGS[mode]}`;
  return path;
}
