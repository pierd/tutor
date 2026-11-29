// Answer comparison helpers, shared by backend and frontend.

// Lowercase, unify apostrophes, drop punctuation; optionally drop accents.
export function normalize(text: string, { accents = true }: { accents?: boolean } = {}) {
  let s = text.normalize("NFC").toLowerCase().replace(/[’`´]/g, "'");
  if (!accents) s = s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  return s
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(text: string) {
  // "j'ai" and "j ai" should match: split on apostrophes too.
  return normalize(text, { accents: false }).split(/[\s']+/).filter(Boolean);
}

// What the learner should say for a card: the gap filled in, or the answer.
export function spokenText(card: { prompt: string; answer: string }) {
  return card.prompt.includes("___") ? card.prompt.replace("___", card.answer).replace("' ", "'") : card.answer;
}

// Spoken answers are judged loosely: every expected word must appear in
// order (accents, punctuation and extra filler words don't matter).
export function matchesSpoken(expected: string, transcript: string) {
  const want = tokens(expected);
  const got = tokens(transcript);
  let i = 0;
  for (const token of got) if (token === want[i]) i++;
  return i === want.length;
}

// Typed answers: exact after normalisation; `accentSlip` when only accents differ.
export function checkTyped(accepted: string[], given: string) {
  const exact = accepted.some((a) => normalize(a) === normalize(given));
  const loose = accepted.some((a) => normalize(a, { accents: false }) === normalize(given, { accents: false }));
  return { correct: exact || loose, accentSlip: !exact && loose };
}

// Typed answer to a card. For a gap card ("nous ___ prêts") the learner may
// also type the words before the gap ("nous sommes"), like they'd say it.
export function checkCardAnswer(card: { prompt: string; accepted: string[] }, given: string) {
  const direct = checkTyped(card.accepted, given);
  if (direct.correct || !card.prompt.includes("___")) return direct;
  const before = normalize(card.prompt.split("___")[0], { accents: false });
  if (before === "") return direct;
  const loose = normalize(given, { accents: false });
  if (!loose.startsWith(before)) return direct;
  // Drop as many characters of `given` as the prefix covers, keeping its accents.
  const exactGiven = normalize(given);
  const rest = exactGiven.slice(exactGiven.length - (loose.length - before.length)).replace(/^['\s]+/, "");
  return checkTyped(card.accepted, rest);
}

// Whether a forms-table cell shows a card's answer: "suis" matches "suis",
// "je suis" and "paie / paye" matches "paie".
export function cellMatches(cell: string, answer: string) {
  const want = tokens(answer).join(" ");
  if (want === "") return false;
  return cell.split("/").some((part) => {
    const got = tokens(part);
    for (let start = 0; start < got.length; start++) {
      if (got.slice(start).join(" ") === want) return true;
    }
    return false;
  });
}

// How a card reads in lists: "nous [sommes] prêts (être)" or "to be → être".
export function cardLine(card: { kind: "meaning" | "form"; prompt: string; cue?: string | null; answer: string }) {
  return card.kind === "form"
    ? `${card.prompt.replace("___", `[${card.answer}]`)}${card.cue ? ` (${card.cue})` : ""}`
    : `${card.prompt} → ${card.answer}`;
}
