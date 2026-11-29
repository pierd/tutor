import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { useTranslation } from "react-i18next";
import type { FunctionReturnType } from "convex/server";
import { CheckCircle2, XCircle } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { cardLine, cellMatches, checkCardAnswer, spokenText } from "../../convex/lib/text";
import { formHealth } from "../../convex/lib/formHealth";
import { useQuery } from "../lib/useQuery";
import { track } from "../lib/posthog";
import { AskCoachButton } from "../coach/AskCoach";
import { AccentBar } from "./AccentBar";
import { EditCardButton } from "./CardEditor";
import { CardPrompt, ListenButton } from "./deck";
import { answer as answerRound, current, isDone, isFirstTry, startRound, type Round } from "./drillRound";
import { Tables } from "./study";

type Deck = FunctionReturnType<typeof api.drill.deck>;
type DrillCard = Deck["cards"][number];
type Kind = "form" | "meaning";

type Setup = { lessons: string[]; grammar: string[]; kind: Kind; includeKnown: boolean };

function loadSetup(key: string): Partial<Setup> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Setup>;
  } catch {
    return {};
  }
}

function saveSetup(key: string, setup: Setup) {
  try {
    localStorage.setItem(key, JSON.stringify(setup));
  } catch {
    // Private mode: the choice just isn't remembered.
  }
}

// Drill: every card of a chosen set (lessons × tenses) until each is answered
// right. A miss comes back three cards later; known forms can be skipped.
export function Drill({
  profileId,
  lessonId,
  unitId,
  targetLang,
}: {
  profileId: Id<"profiles">;
  lessonId?: Id<"lessons">;
  unitId?: Id<"units">;
  targetLang: string;
}) {
  const { t } = useTranslation();
  const deck = useQuery(api.drill.deck, { profileId, lessonId, unitId });
  // LessonView keys this component by scope, so this is read once per scope.
  const storageKey = `tutor.drill.${lessonId ?? unitId ?? profileId}`;
  const [choice, setChoice] = useState<Partial<Setup>>(() => loadSetup(storageKey));
  const [round, setRound] = useState<Round | null>(null);

  const byId = useMemo(() => new Map((deck?.cards ?? []).map((c) => [c._id as string, c])), [deck]);

  if (deck === undefined) return null;
  // The learner's choice, minus lessons and tenses no longer in the deck;
  // forms by default when there are any.
  const setup: Setup = {
    lessons: (choice.lessons ?? []).filter((id) => deck.lessons.some((l) => l._id === id)),
    grammar: (choice.grammar ?? []).filter((id) => deck.grammar.some((g) => g._id === id)),
    kind: choice.kind ?? (deck.cards.some((c) => c.kind === "form") ? "form" : "meaning"),
    includeKnown: choice.includeKnown ?? false,
  };
  if (deck.cards.length === 0) return <p className="text-sm text-gray-500">{t("cards.empty")}</p>;

  const change = (patch: Partial<Setup>) => {
    const next = { ...setup, ...patch };
    setChoice(next);
    saveSetup(storageKey, next);
  };

  if (round === null) {
    return (
      <DrillSetup
        deck={deck}
        setup={setup}
        onChange={change}
        onStart={(ids) => {
          track("drill_started", { cards: ids.length, kind: setup.kind, include_known: setup.includeKnown });
          setRound(startRound(ids));
        }}
      />
    );
  }

  if (isDone(round)) {
    return (
      <DrillSummary
        round={round}
        cards={round.missed.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))}
        onAgain={(ids) => setRound(startRound(ids))}
        onSetup={() => setRound(null)}
      />
    );
  }

  return <DrillRound round={round} byId={byId} targetLang={targetLang} onRound={setRound} onStop={() => setRound(null)} />;
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-sm ${
        on ? "border-gray-900 bg-gray-900 text-white" : "border-gray-300 bg-white text-gray-700 hover:border-gray-900"
      }`}
    >
      {children}
    </button>
  );
}

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

function DrillSetup({
  deck,
  setup,
  onChange,
  onStart,
}: {
  deck: Deck;
  setup: Setup;
  onChange: (patch: Partial<Setup>) => void;
  onStart: (cardIds: string[]) => void;
}) {
  const { t } = useTranslation();
  const kinds = (["form", "meaning"] as const).filter((k) => deck.cards.some((c) => c.kind === k));
  const inSet = deck.cards.filter(
    (c) =>
      c.kind === setup.kind &&
      (setup.lessons.length === 0 || c.lessonIds.some((id) => setup.lessons.includes(id))) &&
      (setup.grammar.length === 0 || c.kind !== "form" || c.itemIds.some((id) => setup.grammar.includes(id))),
  );
  const known = inSet.filter((c) => formHealth(c.stats) === "known");
  const weak = inSet.filter((c) => formHealth(c.stats) === "weak");
  const chosen = setup.includeKnown ? inSet : inSet.filter((c) => formHealth(c.stats) !== "known");
  const grammar = deck.grammar.filter((g) => deck.cards.some((c) => c.kind === "form" && c.itemIds.includes(g._id)));

  return (
    <div className="space-y-5 rounded-xl border border-gray-200 bg-white p-6">
      <p className="text-sm text-gray-600">{t("drill.intro")}</p>

      {kinds.length > 1 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("drill.what")}</p>
          <div className="flex flex-wrap gap-2">
            {kinds.map((k) => (
              <Chip key={k} on={setup.kind === k} onClick={() => onChange({ kind: k })}>
                {t(`drill.kinds.${k}`)}
              </Chip>
            ))}
          </div>
        </div>
      )}

      {deck.lessons.length > 1 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("drill.lessons")}</p>
          <div className="flex flex-wrap gap-2">
            <Chip on={setup.lessons.length === 0} onClick={() => onChange({ lessons: [] })}>
              {t("drill.all")}
            </Chip>
            {deck.lessons.map((lesson) => (
              <Chip key={lesson._id} on={setup.lessons.includes(lesson._id)} onClick={() => onChange({ lessons: toggle(setup.lessons, lesson._id) })}>
                {lesson.title}
              </Chip>
            ))}
          </div>
        </div>
      )}

      {setup.kind === "form" && grammar.length > 1 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("drill.grammar")}</p>
          <div className="flex flex-wrap gap-2">
            <Chip on={setup.grammar.length === 0} onClick={() => onChange({ grammar: [] })}>
              {t("drill.all")}
            </Chip>
            {grammar.map((g) => (
              <Chip key={g._id} on={setup.grammar.includes(g._id)} onClick={() => onChange({ grammar: toggle(setup.grammar, g._id) })}>
                {g.text}
              </Chip>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-1 text-sm text-gray-600">
        <p>
          {t("drill.inSet", { count: inSet.length })}
          {weak.length > 0 && <> · {t("drill.weakCount", { count: weak.length })}</>}
        </p>
        {known.length > 0 && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={setup.includeKnown} onChange={(e) => onChange({ includeKnown: e.target.checked })} />
            {t("drill.includeKnown", { count: known.length })}
          </label>
        )}
      </div>

      <button
        disabled={chosen.length === 0}
        onClick={() => onStart(chosen.map((c) => c._id))}
        className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-40"
      >
        {chosen.length === 0 ? t("drill.allKnown") : t("drill.start", { count: chosen.length })}
      </button>
    </div>
  );
}

type Result = { correct: boolean; accentSlip: boolean; shown: boolean };

function DrillRound({
  round,
  byId,
  targetLang,
  onRound,
  onStop,
}: {
  round: Round;
  byId: Map<string, DrillCard>;
  targetLang: string;
  onRound: (round: Round) => void;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  const cardId = current(round)!;
  const card = byId.get(cardId);

  // A card deleted mid-round (e.g. from the edit button) just drops out.
  useEffect(() => {
    if (!card) onRound({ ...round, queue: round.queue.slice(1) });
  }, [card, round, onRound]);
  if (!card) return null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-500">
        <span>{t("drill.left", { count: round.queue.length })}</span>
        <span className="flex gap-3">
          <span>
            {t("drill.correct")} <b className="text-gray-900">{round.correct}</b>
          </span>
          <span>
            {t("drill.errors")} <b className="text-gray-900">{round.incorrect}</b>
          </span>
          <span>
            {t("drill.streak")} <b className="text-gray-900">{round.streak}</b>
          </span>
          <button onClick={onStop} className="text-gray-500 underline underline-offset-4 hover:text-gray-900">
            {t("drill.stop")}
          </button>
        </span>
      </div>
      {/* Keyed by position too, so a re-asked card starts fresh. */}
      <DrillCardView
        key={`${cardId}:${round.correct + round.incorrect}`}
        card={card}
        firstTry={isFirstTry(round)}
        targetLang={targetLang}
        onNext={(correct) => onRound(answerRound(round, correct))}
      />
    </div>
  );
}

function DrillCardView({
  card,
  firstTry,
  targetLang,
  onNext,
}: {
  card: DrillCard;
  firstTry: boolean;
  targetLang: string;
  onNext: (correct: boolean) => void;
}) {
  const { t } = useTranslation();
  const record = useMutation(api.drill.answer);
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const settle = (r: Result, given?: string) => {
    setResult(r);
    track("drill_answered", { correct: r.correct, first_try: firstTry, shown: r.shown, accent_slip: r.accentSlip });
    void record({ cardId: card._id, correct: r.correct, firstTry, given });
  };

  return (
    <div
      className="space-y-4 rounded-xl border border-gray-200 bg-white p-6"
      onKeyDown={(e) => {
        if (e.key === "Enter" && result) {
          e.preventDefault();
          onNext(result.correct);
        }
      }}
    >
      <CardPrompt card={{ ...card, cue: card.cue ?? undefined }} revealed={result !== null} />
      {!firstTry && !result && <p className="text-xs text-amber-700">{t("drill.again")}</p>}

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (result || !text.trim()) return;
          const checked = checkCardAnswer(card, text);
          settle({ ...checked, shown: false }, text);
        }}
      >
        <div className="flex gap-2">
          <input
            ref={inputRef}
            autoFocus
            value={text}
            disabled={result !== null}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("lesson.typePlaceholder")}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            className="min-w-0 flex-1 rounded-lg border border-gray-300 px-4 py-2 text-lg outline-none focus:border-gray-900"
          />
          {!result && (
            <button type="submit" className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white">
              {t("lesson.check")}
            </button>
          )}
        </div>
        {!result && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <AccentBar lang={targetLang} inputRef={inputRef} value={text} onChange={setText} />
            <button
              type="button"
              onClick={() => settle({ correct: false, accentSlip: false, shown: true })}
              className="text-sm text-gray-500 underline underline-offset-4 hover:text-gray-900"
            >
              {t("drill.show")}
            </button>
          </div>
        )}
      </form>

      {result && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {result.correct ? <CheckCircle2 size={18} className="text-green-600" /> : <XCircle size={18} className="text-red-600" />}
            <span className={result.correct ? "text-green-800" : "text-red-800"}>
              {result.correct
                ? result.accentSlip
                  ? t("cards.accentSlip", { answer: card.answer })
                  : t("lesson.verdict.correct")
                : t("cards.wasAnswer", { answer: spokenText(card) })}
            </span>
            <ListenButton cardId={card._id} />
          </div>
          {!result.correct && card.mainItemId && <MissTables itemId={card.mainItemId} answer={card.answer} />}
          <div className="flex flex-wrap items-center gap-2">
            <button autoFocus onClick={() => onNext(result.correct)} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white">
              {t("lesson.next")}
            </button>
            <EditCardButton cardId={card._id} />
            {card.mainItemId && <CoachAboutCard itemId={card.mainItemId} line={cardLine(card)} />}
          </div>
        </div>
      )}
    </div>
  );
}

function CoachAboutCard({ itemId, line }: { itemId: Id<"items">; line: string }) {
  return <AskCoachButton topic={{ focus: { kind: "item", itemId }, label: line }} />;
}

// After a miss: the word's forms table with the missed form highlighted, and
// its notes. Only tables that show the answer.
function MissTables({ itemId, answer }: { itemId: Id<"items">; answer: string }) {
  const item = useQuery(api.drill.itemDetails, { itemId });
  if (!item) return null;
  const tables = item.tables.filter((table) => table.rows.some((row) => row.slice(1).some((cell) => cellMatches(cell, answer))));
  if (tables.length === 0 && !item.notes) return null;
  return (
    <div className="space-y-2 text-sm">
      {tables.length > 0 && (
        <Tables tables={tables} cellClass={(cell) => (cellMatches(cell, answer) ? "bg-red-50 text-red-800" : "")} />
      )}
      {item.notes && <p className="text-gray-500">{item.notes}</p>}
    </div>
  );
}

function DrillSummary({
  round,
  cards,
  onAgain,
  onSetup,
}: {
  round: Round;
  cards: DrillCard[];
  onAgain: (cardIds: string[]) => void;
  onSetup: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-8">
      <div className="text-center">
        <p className="text-3xl font-bold text-gray-900">
          {round.total - round.missed.length} / {round.total}
        </p>
        <p className="text-gray-600">{t("drill.firstTry")}</p>
      </div>
      {cards.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("drill.missed")}</p>
          <ul className="space-y-0.5 text-sm text-gray-800">
            {cards.map((card) => (
              <li key={card._id}>{cardLine(card)}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        {cards.length > 0 && (
          <button
            onClick={() => onAgain(cards.map((c) => c._id))}
            className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            {t("drill.drillMissed", { count: cards.length })}
          </button>
        )}
        <button onClick={onSetup} className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-100">
          {t("drill.newRound")}
        </button>
      </div>
    </div>
  );
}
