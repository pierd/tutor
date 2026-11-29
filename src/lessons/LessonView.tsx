import { useMutation } from "convex/react";
import { useQuery, useStableQuery } from "../lib/useQuery";
import { useTranslation } from "react-i18next";
import { ArrowLeft, BookOpen, Eye, Glasses, Layers, Loader2, Mic, Repeat, Sparkles, Users } from "lucide-react";
import { useState } from "react";
import { navigate } from "../lib/router";
import { SharedBadge, ShareUnitDialog } from "./ShareUnit";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { track } from "../lib/posthog";
import { useMinuteClock } from "../lib/useMinuteClock";
import { Link } from "../lib/Link";
import { profilePath, type Mode } from "../lib/routes";
import { Drill } from "./Drill";
import { Flashcards } from "./Flashcards";
import { ItemList } from "./ItemList";
import { ProgressBar } from "./LessonNav";
import { PassiveCards } from "./PassiveCards";
import { PassiveStudy } from "./PassiveStudy";
import { Reading } from "./Reading";
import { SayWord } from "./SayWord";
import { LessonGuide } from "./study";
import { TranslationLesson } from "./TranslationLesson";

const MODES: { mode: Mode; icon: typeof Layers; ai: boolean }[] = [
  { mode: "flashcards", icon: Layers, ai: false },
  { mode: "drill", icon: Repeat, ai: false },
  { mode: "say", icon: Mic, ai: false },
  { mode: "reading", icon: BookOpen, ai: true },
  { mode: "sentences", icon: Sparkles, ai: true },
  { mode: "passiveCards", icon: Eye, ai: false },
  { mode: "passiveStudy", icon: Glasses, ai: false },
];

// One lesson, a whole unit (all its lessons' items) or "Everything":
// progress, practice modes, and its items. The practice mode is part of the
// URL, so back leaves it.
export function LessonView({
  profile,
  lessonId,
  unitId,
  mode,
}: {
  profile: Doc<"profiles">;
  lessonId?: Id<"lessons">;
  unitId?: Id<"units">;
  mode?: Mode;
}) {
  const { t } = useTranslation();
  const now = useMinuteClock();
  const lesson = useQuery(api.units.getLesson, lessonId ? { lessonId } : "skip");
  const tree = useStableQuery(api.units.tree, { profileId: profile._id, now });
  const unit = useQuery(api.units.getUnit, unitId ? { unitId } : "skip");
  const readings = useQuery(api.reading.history, { profileId: profile._id, lessonId, unitId });
  const rebuild = useMutation(api.coach.rebuildLesson);

  const progress = lessonId
    ? tree?.units.flatMap((u) => u.lessons).find((l) => l._id === lessonId)?.progress
    : unitId
      ? tree?.units.find((u) => u._id === unitId)?.progress
      : tree?.everything;
  const title = lessonId ? lesson?.title : unitId ? unit?.title : t("nav.everything");
  const scope = { lessonId, unitId };
  const [sharingOpen, setSharingOpen] = useState(false);
  const sharing = unitId ? tree?.units.find((u) => u._id === unitId)?.sharing : undefined;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        {lesson && (
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {lesson.unitTitle}
            {lesson.access.role !== "owner" && <SharedBadge role={lesson.access.role} />}
          </p>
        )}
        {unitId && <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t("nav.wholeUnit")}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="min-w-0 text-2xl font-bold break-words text-gray-900">{title}</h1>
          {unit && (
            <button
              onClick={() => setSharingOpen(true)}
              className="flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100"
            >
              <Users size={14} />
              {unit.access.role === "owner"
                ? sharing?.role === "owner"
                  ? t("sharing.sharedWith", { count: sharing.members })
                  : t("sharing.share")
                : <>
                    {t("sharing.sharedBy", { name: sharing && sharing.role !== "owner" ? sharing.ownerName : "" })}
                    <SharedBadge role={unit.access.role} />
                  </>}
            </button>
          )}
        </div>
        {sharingOpen && unit && (
          <ShareUnitDialog
            unitId={unit._id}
            unitTitle={unit.title}
            onClose={() => setSharingOpen(false)}
            onLeft={() => navigate(profilePath(profile._id))}
          />
        )}
        {!lessonId && !unitId && profile.goal && <p className="mt-1 text-sm text-gray-500">{profile.goal}</p>}
        {lesson?.description && <p className="mt-1 text-sm text-gray-500">{lesson.description}</p>}
        {unit?.description && <p className="mt-1 text-sm text-gray-500">{unit.description}</p>}
        {progress && (
          <div className="mt-3 flex items-center gap-3">
            <ProgressBar progress={progress} className="max-w-xs flex-1" />
            <span className="text-sm text-gray-600">
              {Math.round(progress.strength * 100)}% · {t("progress.itemCount", { count: progress.items })}
              {progress.due > 0 && <> · {t("progress.dueCount", { count: progress.due })}</>}
            </span>
          </div>
        )}
      </header>

      {lesson?.status === "building" ? (
        <p className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white p-6 text-gray-500">
          <Loader2 size={18} className="animate-spin" /> {t("lessonStatus.building")}
        </p>
      ) : lesson?.status === "failed" ? (
        <div className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-6">
          <p className="text-sm text-red-700">{t("lessonStatus.buildFailed")}</p>
          {lesson.error && <p className="text-xs text-red-500">{lesson.error}</p>}
          {lesson.access.role !== "viewer" && <button
            onClick={() => void rebuild({ lessonId: lesson._id })}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm"
          >
            {t("lessonStatus.retry")}
          </button>}
        </div>
      ) : mode === undefined ? (
        <>
          {lesson && <LessonGuide lesson={lesson} profileId={profile._id} />}
          <div className="grid gap-3 sm:grid-cols-2">
            {MODES.map(({ mode: m, icon: Icon, ai }) => (
              <Link
                key={m}
                to={profilePath(profile._id, scope, m)}
                onClick={() => track("lesson_mode_selected", { lesson_mode: m })}
                className="block rounded-xl border border-gray-200 bg-white p-4 text-left transition-colors hover:border-gray-900"
              >
                <div className="flex items-center gap-2 font-semibold text-gray-900">
                  <Icon size={18} /> {t(`modes.${m}.title`)}
                  {ai && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-xs font-medium text-violet-700">AI</span>}
                  {m === "reading" && readings && readings.length > 0 && (
                    <span className="ml-auto text-xs font-normal text-gray-500">
                      {t("modes.reading.count", { count: readings.length })}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm text-gray-500">{t(`modes.${m}.description`)}</p>
              </Link>
            ))}
          </div>
          <ItemList profileId={profile._id} lessonId={lessonId} unitId={unitId} />
        </>
      ) : (
        <div className="space-y-4">
          <Link
            to={profilePath(profile._id, scope)}
            className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900"
          >
            <ArrowLeft size={16} /> {t("modes.back")}
          </Link>
          {mode === "flashcards" ? (
            <Flashcards profileId={profile._id} lessonId={lessonId} unitId={unitId} targetLang={profile.targetLang} />
          ) : mode === "drill" ? (
            <Drill
              key={lessonId ?? unitId ?? "everything"}
              profileId={profile._id} lessonId={lessonId} unitId={unitId} targetLang={profile.targetLang} />
          ) : mode === "say" ? (
            <SayWord profileId={profile._id} lessonId={lessonId} unitId={unitId} />
          ) : mode === "passiveCards" ? (
            <PassiveCards profileId={profile._id} lessonId={lessonId} unitId={unitId} />
          ) : mode === "passiveStudy" ? (
            <PassiveStudy profileId={profile._id} lessonId={lessonId} unitId={unitId} />
          ) : mode === "reading" ? (
            <Reading profile={profile} lessonId={lessonId} unitId={unitId} />
          ) : (
            <TranslationLesson profile={profile} lessonId={lessonId} unitId={unitId} />
          )}
        </div>
      )}
    </div>
  );
}
