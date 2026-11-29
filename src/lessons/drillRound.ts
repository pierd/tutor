// A drill round: every card of the set once, a miss comes back a few cards
// later, the round ends when every card has been answered right. Pure, so the
// rules are testable.

export const REQUEUE_GAP = 3;

export type Round = {
  queue: string[];
  total: number;
  // Cards already shown this round (the next answer isn't a first try).
  seen: string[];
  // Cards answered wrong at least once this round.
  missed: string[];
  correct: number;
  incorrect: number;
  streak: number;
};

export function shuffled<T>(items: T[], random: () => number = Math.random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function startRound(cardIds: string[], random: () => number = Math.random): Round {
  return { queue: shuffled(cardIds, random), total: cardIds.length, seen: [], missed: [], correct: 0, incorrect: 0, streak: 0 };
}

export const current = (round: Round) => round.queue[0] ?? null;
export const isFirstTry = (round: Round) => !round.seen.includes(round.queue[0]);
export const isDone = (round: Round) => round.queue.length === 0;

// Records the answer to the current card and moves on.
export function answer(round: Round, correct: boolean): Round {
  const [cardId, ...rest] = round.queue;
  if (cardId === undefined) return round;
  const seen = round.seen.includes(cardId) ? round.seen : [...round.seen, cardId];
  if (correct) {
    return { ...round, queue: rest, seen, correct: round.correct + 1, streak: round.streak + 1 };
  }
  const queue = [...rest];
  queue.splice(Math.min(REQUEUE_GAP, queue.length), 0, cardId);
  return {
    ...round,
    queue,
    seen,
    missed: round.missed.includes(cardId) ? round.missed : [...round.missed, cardId],
    incorrect: round.incorrect + 1,
    streak: 0,
  };
}
