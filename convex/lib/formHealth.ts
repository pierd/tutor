// How well a learner knows one card (one form of a word), from its stats.
// Pure, shared by backend and frontend.

export type CardStatsSummary = {
  correct: number;
  incorrect: number;
  streak: number;
  lastCorrectAt?: number | null;
};

export type FormHealth = "new" | "weak" | "learning" | "known";

// Right this many times in a row (across rounds and card modes) = known: the
// drill skips it unless the learner includes known forms.
export const KNOWN_STREAK = 3;

export function formHealth(stats: CardStatsSummary | null | undefined): FormHealth {
  if (!stats || stats.correct + stats.incorrect === 0) return "new";
  if (stats.streak >= KNOWN_STREAK) return "known";
  if (stats.streak === 0) return "weak";
  return "learning";
}

// The weaker of two healths, for a table cell that several cards share
// (je finis / tu finis).
const ORDER: FormHealth[] = ["weak", "learning", "new", "known"];
export function worseHealth(a: FormHealth, b: FormHealth): FormHealth {
  return ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b;
}
