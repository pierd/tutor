import { useState } from "react";
import { useMutation } from "convex/react";
import { useQuery, useStableQuery } from "../lib/useQuery";
import { useTranslation } from "react-i18next";
import { Bot, ChevronDown, ChevronRight, FlaskConical, Layers, Loader2, Users } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { AskCoachButton } from "../coach/AskCoach";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { useMinuteClock } from "../lib/useMinuteClock";
import { Link } from "../lib/Link";
import { profilePath } from "../lib/routes";
import { navigate } from "../lib/router";
import { SharedBadge, ShareUnitDialog } from "./ShareUnit";
import { PendingShares } from "./PendingShares";

export type Selection =
  | { kind: "everything" }
  | { kind: "lesson"; lessonId: Id<"lessons"> }
  | { kind: "unit"; unitId: Id<"units"> }
  | { kind: "agents" }
  | { kind: "lab" }
  | { kind: "wishlist" };

type Progress = { items: number; strength: number; due: number };

export function ProgressBar({ progress, className = "" }: { progress: Progress; className?: string }) {
  return (
    <div className={`h-1.5 rounded-full bg-gray-200 ${className}`}>
      <div
        className="h-1.5 rounded-full bg-gray-900 transition-all"
        style={{ width: `${Math.round(progress.strength * 100)}%` }}
      />
    </div>
  );
}

function Row({
  title,
  progress,
  active,
  to,
  indent = false,
  status,
}: {
  title: string;
  progress: Progress;
  active: boolean;
  to: string;
  indent?: boolean;
  status?: "building" | "failed";
}) {
  const { t } = useTranslation();
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={`block rounded-lg px-3 py-2 text-left transition-colors ${indent ? "ml-6" : "w-full"} ${
        active ? "bg-gray-900 text-white" : "text-gray-800 hover:bg-gray-100"
      }`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-medium">{title}</span>
        {status === "building" ? (
          <Loader2 size={12} className="shrink-0 animate-spin" />
        ) : status === "failed" ? (
          <span className={`shrink-0 text-xs ${active ? "text-red-200" : "text-red-600"}`}>{t("lessonStatus.failed")}</span>
        ) : progress.due > 0 && (
          <span className={`shrink-0 text-xs ${active ? "text-gray-300" : "text-amber-700"}`}>
            {t("nav.due", { count: progress.due })}
          </span>
        )}
      </div>
      <ProgressBar progress={progress} className={`mt-1.5 ${active ? "bg-gray-700 [&>div]:bg-white" : ""}`} />
    </Link>
  );
}

// Which units the learner collapsed (or expanded), per profile, in this
// browser. Units without a choice start collapsed once closed.
function useCollapsedUnits(profileId: string) {
  const key = `tutor.collapsedUnits.${profileId}`;
  const [choices, setChoices] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const isCollapsed = (unit: { _id: string; closedAt?: number }) => choices[unit._id] ?? unit.closedAt !== undefined;
  const toggle = (unit: { _id: string; closedAt?: number }) => {
    const next = { ...choices, [unit._id]: !isCollapsed(unit) };
    setChoices(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Not remembered; still toggles for this visit.
    }
  };
  return { isCollapsed, toggle };
}

export function LessonNav({
  profile,
  selection,
  isAdmin,
}: {
  profile: Doc<"profiles">;
  selection: Selection;
  isAdmin: boolean;
}) {
  const { t } = useTranslation();
  const now = useMinuteClock();
  const tree = useStableQuery(api.units.tree, { profileId: profile._id, now });
  const starter = useQuery(api.units.starterUnitFor, { profileId: profile._id });
  const addStarter = useMutation(api.units.addStarterUnit);
  const { isCollapsed, toggle } = useCollapsedUnits(profile._id);
  const [sharingUnit, setSharingUnit] = useState<{ _id: Id<"units">; title: string } | null>(null);

  if (tree === undefined) return null;

  return (
    <nav className="space-y-4">
      <PendingShares profile={profile} />
      <Row
        title={t("nav.everything")}
        progress={tree.everything}
        active={selection.kind === "everything"}
        to={profilePath(profile._id)}
      />
      {tree.units.map((unit) => {
        const collapsed = isCollapsed(unit);
        const active = selection.kind === "unit" && selection.unitId === unit._id;
        // A collapsed unit still shows the lesson that's open.
        const lessons = collapsed
          ? unit.lessons.filter((l) => selection.kind === "lesson" && selection.lessonId === l._id)
          : unit.lessons;
        return (
          <div key={unit._id} className="space-y-1">
            <div className="flex items-stretch gap-1">
              <button
                onClick={() => toggle(unit)}
                aria-expanded={!collapsed}
                aria-label={t(collapsed ? "nav.expand" : "nav.collapse")}
                title={t(collapsed ? "nav.expand" : "nav.collapse")}
                className="shrink-0 rounded-lg px-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
              >
                {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              </button>
              <Link
                to={profilePath(profile._id, { unitId: unit._id })}
                aria-current={active ? "page" : undefined}
                className={`block min-w-0 flex-1 rounded-lg px-2 py-1.5 transition-colors ${
                  active ? "bg-gray-900 text-white" : "text-gray-500 hover:bg-gray-100"
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide">
                  <Layers size={12} className="shrink-0" /> <span className="truncate">{unit.title}</span>
                  <span className="ml-auto shrink-0 font-normal normal-case">
                    {collapsed && unit.progress.due > 0 && (
                      <span className={active ? "text-gray-300" : "text-amber-700"}>
                        {t("nav.due", { count: unit.progress.due })} ·{" "}
                      </span>
                    )}
                    {Math.round(unit.progress.strength * 100)}%
                  </span>
                </div>
                <ProgressBar
                  progress={unit.progress}
                  className={`mt-1 ${active ? "bg-gray-700 [&>div]:bg-white" : ""}`}
                />
              </Link>
              {unit.sharing && (
                <button
                  onClick={() => setSharingUnit(unit)}
                  title={
                    unit.sharing.role === "owner"
                      ? t("sharing.sharedWith", { count: unit.sharing.members })
                      : t("sharing.sharedBy", { name: unit.sharing.ownerName })
                  }
                  aria-label={t("sharing.options")}
                  className="flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-900"
                >
                  <Users size={14} />
                  {unit.sharing.role === "owner" ? (
                    <span className="text-[10px] leading-none">{unit.sharing.members}</span>
                  ) : (
                    <SharedBadge role={unit.sharing.role} />
                  )}
                </button>
              )}
            </div>
            {lessons.map((lesson) => (
              <Row
                key={lesson._id}
                indent
                title={lesson.title}
                progress={lesson.progress}
                status={lesson.status}
                active={selection.kind === "lesson" && selection.lessonId === lesson._id}
                to={profilePath(profile._id, { lessonId: lesson._id })}
              />
            ))}
          </div>
        );
      })}
      {sharingUnit && (
        <ShareUnitDialog
          unitId={sharingUnit._id}
          unitTitle={sharingUnit.title}
          onClose={() => setSharingUnit(null)}
          onLeft={() => {
            setSharingUnit(null);
            navigate(profilePath(profile._id));
          }}
        />
      )}
      {starter && (
        <button
          onClick={() => void addStarter({ profileId: profile._id })}
          className="w-full rounded-lg border border-dashed border-gray-300 px-3 py-2 text-left text-sm text-gray-600 hover:bg-white"
        >
          {t("nav.addStarter", { title: starter.title })}
        </button>
      )}
      <AskCoachButton className="w-full py-2">{t("nav.coach")}</AskCoachButton>
      <Link
        to="/agents"
        className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm ${
          selection.kind === "agents" ? "bg-gray-900 text-white" : "text-gray-500 hover:bg-gray-100"
        }`}
      >
        <Bot size={14} /> {t("nav.agents")}
      </Link>
      {isAdmin && (
        <Link
          to="/lab"
          className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm ${
            selection.kind === "lab" ? "bg-gray-900 text-white" : "text-gray-500 hover:bg-gray-100"
          }`}
        >
          <FlaskConical size={14} /> {t("nav.lab")}
        </Link>
      )}
      {isAdmin && (
        <Link
          to="/wishlist"
          className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm ${
            selection.kind === "wishlist" ? "bg-gray-900 text-white" : "text-gray-500 hover:bg-gray-100"
          }`}
        >
          <Users size={14} /> {t("nav.wishlist")}
        </Link>
      )}
    </nav>
  );
}
