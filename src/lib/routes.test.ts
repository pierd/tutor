import { describe, expect, test } from "vitest";
import { parseRoute, profilePath } from "./routes";

describe("routes", () => {
  test("parses every page", () => {
    expect(parseRoute("/")).toEqual({ kind: "home" });
    expect(parseRoute("/agents")).toEqual({ kind: "agents" });
    expect(parseRoute("/lab")).toEqual({ kind: "lab" });
    expect(parseRoute("/wishlist")).toEqual({ kind: "wishlist" });
    expect(parseRoute("/profiles/new")).toEqual({ kind: "newProfile" });
    expect(parseRoute("/p/abc")).toEqual({ kind: "profile", profileId: "abc" });
    expect(parseRoute("/p/abc/passive-cards")).toEqual({ kind: "profile", profileId: "abc", mode: "passiveCards" });
    expect(parseRoute("/p/abc/lessons/xyz")).toEqual({ kind: "profile", profileId: "abc", lessonId: "xyz", mode: undefined });
    expect(parseRoute("/p/abc/lessons/xyz/reading")).toEqual({
      kind: "profile",
      profileId: "abc",
      lessonId: "xyz",
      mode: "reading",
    });
    expect(parseRoute("/p/abc/units/u1")).toEqual({ kind: "profile", profileId: "abc", unitId: "u1", mode: undefined });
    expect(parseRoute("/p/abc/units/u1/say")).toEqual({ kind: "profile", profileId: "abc", unitId: "u1", mode: "say" });
  });

  test("unknown paths are notFound", () => {
    for (const path of ["/nope", "/p", "/p/abc/nope", "/p/abc/lessons", "/p/abc/lessons/xyz/nope", "/p/abc/lessons/xyz/say/x", "/p/abc/units", "/p/abc/units/u1/nope"]) {
      expect(parseRoute(path)).toEqual({ kind: "notFound" });
    }
  });

  test("profilePath round-trips", () => {
    for (const path of ["/p/abc", "/p/abc/flashcards", "/p/abc/lessons/xyz", "/p/abc/lessons/xyz/passive-study", "/p/abc/units/u1", "/p/abc/units/u1/reading"]) {
      const route = parseRoute(path);
      if (route.kind !== "profile") throw new Error(path);
      expect(profilePath(route.profileId, route, route.mode)).toBe(path);
    }
  });
});
