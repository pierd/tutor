import { describe, expect, test } from "vitest";
import { answer, current, isDone, isFirstTry, startRound } from "./drillRound";
import { cellMatches, checkCardAnswer } from "../../convex/lib/text";
import { formHealth } from "../../convex/lib/formHealth";

const inOrder = () => 0.999; // shuffled() keeps the order with this

describe("drill round", () => {
  test("a miss comes back three cards later and the round ends when all are right", () => {
    let round = startRound(["a", "b", "c", "d", "e"], inOrder);
    const first = current(round)!;
    round = answer(round, false);
    expect(round.queue.indexOf(first)).toBe(3);
    expect(round.missed).toEqual([first]);
    while (!isDone(round)) {
      if (current(round) === first) expect(isFirstTry(round)).toBe(false);
      round = answer(round, true);
    }
    expect(round.correct).toBe(5);
    expect(round.incorrect).toBe(1);
  });

  test("a miss near the end goes to the back", () => {
    let round = startRound(["a", "b"], inOrder);
    round = answer(round, true);
    round = answer(round, false);
    expect(round.queue).toHaveLength(1);
    expect(isFirstTry(round)).toBe(false);
  });
});

describe("answer checking", () => {
  const card = { prompt: "nous ___ prêts", accepted: ["sommes"] };
  test("the words before the gap may be typed too", () => {
    expect(checkCardAnswer(card, "sommes").correct).toBe(true);
    expect(checkCardAnswer(card, "nous sommes").correct).toBe(true);
    expect(checkCardAnswer(card, "Nous  sommes").correct).toBe(true);
    expect(checkCardAnswer(card, "nous êtes").correct).toBe(false);
  });
  test("elision before the gap", () => {
    const elided = { prompt: "j'___ faim", accepted: ["ai"] };
    expect(checkCardAnswer(elided, "j'ai").correct).toBe(true);
    expect(checkCardAnswer(elided, "j’ai").correct).toBe(true);
  });
  test("accent slips are still flagged", () => {
    const r = checkCardAnswer({ prompt: "j'___ du pain", accepted: ["achète"] }, "j'achete");
    expect(r).toEqual({ correct: true, accentSlip: true });
  });
});

describe("forms tables", () => {
  test("cells match a card's answer", () => {
    expect(cellMatches("suis", "suis")).toBe(true);
    expect(cellMatches("je suis", "suis")).toBe(true);
    expect(cellMatches("j'ai", "ai")).toBe(true);
    expect(cellMatches("paie / paye", "paye")).toBe(true);
    expect(cellMatches("nous sommes", "es")).toBe(false);
  });
  test("health", () => {
    expect(formHealth(null)).toBe("new");
    expect(formHealth({ correct: 1, incorrect: 1, streak: 0 })).toBe("weak");
    expect(formHealth({ correct: 2, incorrect: 0, streak: 2 })).toBe("learning");
    expect(formHealth({ correct: 3, incorrect: 1, streak: 3 })).toBe("known");
  });
});
