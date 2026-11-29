import { useState } from "react";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useTranslation } from "react-i18next";
import { Pencil, Plus } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { cardLine } from "../../convex/lib/text";
import { formHealth, type CardStatsSummary, type FormHealth } from "../../convex/lib/formHealth";
import { track } from "../lib/posthog";
import { useQuery } from "../lib/useQuery";

type Kind = "meaning" | "form";
export type EditableCard = {
  _id: Id<"cards">;
  kind: Kind;
  prompt: string;
  cue: string | null;
  answer: string;
  accepted: string[];
};

const ERRORS = ["viewOnly", "duplicate", "invalid", "notFound"];

function errorKey(error: unknown) {
  const code = error instanceof ConvexError && typeof error.data === "string" ? error.data : "";
  return ERRORS.includes(code) ? `cardEdit.errors.${code}` : "cardEdit.errors.generic";
}


const DOT_CLASSES: Record<FormHealth, string> = {
  new: "bg-gray-200",
  weak: "bg-red-500",
  learning: "bg-amber-400",
  known: "bg-green-600",
};

export function HealthDot({ health }: { health: FormHealth }) {
  const { t } = useTranslation();
  return (
    <span
      title={t(`cardEdit.health.${health}`)}
      aria-label={t(`cardEdit.health.${health}`)}
      className={`inline-block size-2.5 shrink-0 rounded-full ${DOT_CLASSES[health]}`}
    />
  );
}

// Edits an existing card (`card`) or adds a new one to `itemId`.
export function CardEditor({
  card,
  itemId,
  onDone,
}: {
  card?: EditableCard;
  itemId?: Id<"items">;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const update = useMutation(api.cards.update);
  const remove = useMutation(api.cards.remove);
  const add = useMutation(api.cards.add);
  const [kind, setKind] = useState<Kind>(card?.kind ?? "form");
  const [prompt, setPrompt] = useState(card?.prompt ?? "");
  const [cue, setCue] = useState(card?.cue ?? "");
  const [answer, setAnswer] = useState(card?.answer ?? "");
  const [also, setAlso] = useState(
    (card?.accepted ?? []).filter((a) => a !== card?.answer).join(", "),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const gapProblem = kind === "form" && prompt.split("___").length !== 2;
  const empty = prompt.trim() === "" || answer.trim() === "";

  const run = async (work: () => Promise<unknown>, event: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      track(event, { card_kind: kind });
      onDone();
    } catch (e) {
      setError(t(errorKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const accepted = also
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);

  const save = () =>
    card
      ? run(() => update({ cardId: card._id, prompt, cue, answer, accepted: [answer.trim(), ...accepted] }), "card_edited")
      : run(() => add({ itemId: itemId!, kind, prompt, cue, answer, accepted }), "card_added");

  const field = "w-full min-w-0 rounded-md border border-gray-300 px-2 py-1 text-sm outline-none focus:border-gray-900";

  return (
    <form
      className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!gapProblem && !empty && !busy) void save();
      }}
    >
      {!card && (
        <div className="flex gap-3">
          {(["form", "meaning"] as const).map((k) => (
            <label key={k} className="flex items-center gap-1">
              <input type="radio" checked={kind === k} onChange={() => setKind(k)} /> {t(`cardEdit.kinds.${k}`)}
            </label>
          ))}
        </div>
      )}
      <label className="block">
        <span className="text-xs text-gray-500">{kind === "form" ? t("cardEdit.formPrompt") : t("cardEdit.meaningPrompt")}</span>
        <input autoFocus value={prompt} onChange={(e) => setPrompt(e.target.value)} className={field} />
      </label>
      {kind === "form" && (
        <label className="block">
          <span className="text-xs text-gray-500">{t("cardEdit.cue")}</span>
          <input value={cue} onChange={(e) => setCue(e.target.value)} className={field} />
        </label>
      )}
      <label className="block">
        <span className="text-xs text-gray-500">{t("cardEdit.answer")}</span>
        <input value={answer} onChange={(e) => setAnswer(e.target.value)} className={field} />
      </label>
      <label className="block">
        <span className="text-xs text-gray-500">{t("cardEdit.alsoAccepted")}</span>
        <input value={also} onChange={(e) => setAlso(e.target.value)} className={field} />
      </label>
      {gapProblem && prompt !== "" && <p className="text-xs text-red-700">{t("cardEdit.gapRule")}</p>}
      {error && <p className="text-xs text-red-700">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={busy || gapProblem || empty}
          className="rounded-md bg-gray-900 px-3 py-1 text-sm font-medium text-white disabled:opacity-40"
        >
          {t("cardEdit.save")}
        </button>
        <button type="button" onClick={onDone} className="rounded-md px-3 py-1 text-sm text-gray-600 hover:bg-gray-200">
          {t("cardEdit.cancel")}
        </button>
        {card && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm(t("cardEdit.confirmDelete"))) void run(() => remove({ cardId: card._id }), "card_deleted");
            }}
            className="ml-auto rounded-md px-3 py-1 text-sm text-red-700 hover:bg-red-50"
          >
            {t("cardEdit.delete")}
          </button>
        )}
      </div>
    </form>
  );
}

type ItemCard = EditableCard & { editable: boolean; stats: CardStatsSummary | null };

// All cards of an item, how the learner does on each, and editing.
export function ItemCards({ itemId, cards }: { itemId: Id<"items">; cards: ItemCard[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Id<"cards"> | "new" | null>(null);

  return (
    <div>
      <button onClick={() => setOpen((o) => !o)} className="text-sm font-medium text-gray-700 underline-offset-4 hover:underline">
        {t("cardEdit.cards", { count: cards.length })}
      </button>
      {open && (
        <div className="mt-2 space-y-1">
          <ul className="space-y-1">
            {cards.map((card) => (
              <li key={card._id}>
                {editing === card._id ? (
                  <CardEditor card={card} onDone={() => setEditing(null)} />
                ) : (
                  <div className="flex items-center gap-2">
                    <HealthDot health={formHealth(card.stats)} />
                    <span className="min-w-0 flex-1 break-words text-gray-800">{cardLine(card)}</span>
                    {card.stats && (
                      <span className="shrink-0 text-xs text-gray-400">
                        {card.stats.correct}✓ {card.stats.incorrect}✗
                      </span>
                    )}
                    {card.editable && (
                      <button
                        onClick={() => setEditing(card._id)}
                        aria-label={t("cardEdit.edit")}
                        title={t("cardEdit.edit")}
                        className="shrink-0 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-900"
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {editing === "new" ? (
            <CardEditor itemId={itemId} onDone={() => setEditing(null)} />
          ) : (
            <button
              onClick={() => setEditing("new")}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-gray-600 hover:bg-gray-100"
            >
              <Plus size={14} /> {t("cardEdit.add")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// "Edit card" from a practice mode, after answering.
export function EditCardButton({ cardId }: { cardId: Id<"cards"> }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100"
      >
        <Pencil size={14} /> {t("cardEdit.edit")}
      </button>
      {open && <PracticeCardEditor cardId={cardId} onDone={() => setOpen(false)} />}
    </>
  );
}

function PracticeCardEditor({ cardId, onDone }: { cardId: Id<"cards">; onDone: () => void }) {
  const { t } = useTranslation();
  const card = useQuery(api.cards.get, { cardId });
  if (card === undefined) return null;
  return (
    <div className="basis-full">
      {card === null ? null : card.editable ? (
        <CardEditor card={card} onDone={onDone} />
      ) : (
        <p className="text-sm text-gray-500">{t("cardEdit.errors.viewOnly")}</p>
      )}
    </div>
  );
}
