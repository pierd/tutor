import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useTranslation } from "react-i18next";
import { Loader2, Users, X } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { useQuery } from "../lib/useQuery";
import { track } from "../lib/posthog";
import { navigate } from "../lib/router";
import { profilePath } from "../lib/routes";

type Role = "viewer" | "editor";

const fieldClass =
  "rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-900";

// Sharing a unit. The owner adds people by email as viewers or editors,
// changes roles and removes them; a member sees who shared it and can leave.
export function ShareUnitDialog({
  unitId,
  unitTitle,
  onClose,
  onLeft,
}: {
  unitId: Id<"units">;
  unitTitle: string;
  onClose: () => void;
  onLeft: () => void;
}) {
  const { t } = useTranslation();
  const info = useQuery(api.sharing.forUnit, { unitId });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/30 p-4 sm:items-center"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("sharing.title", { title: unitTitle })}
        className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <Users size={18} className="shrink-0" /> {t("sharing.title", { title: unitTitle })}
          </h2>
          <button onClick={onClose} aria-label={t("sharing.close")} className="rounded-lg p-1 text-gray-500 hover:bg-gray-100">
            <X size={18} />
          </button>
        </div>
        <p className="text-sm text-gray-500">{t("sharing.explain")}</p>
        {info === undefined ? (
          <Loader2 size={18} className="animate-spin text-gray-400" />
        ) : info === null ? null : info.role === "owner" ? (
          <OwnerPanel unitId={unitId} shares={info.shares} />
        ) : (
          <MemberPanel
            unitId={unitId}
            role={info.role}
            ownerName={info.ownerName ?? ""}
            shareId={info.shareId!}
            profileId={info.profileId!}
            profileIds={info.profileIds}
            onLeft={onLeft}
          />
        )}
      </div>
    </div>
  );
}

function RoleSelect({ value, onChange, label }: { value: Role; onChange: (role: Role) => void; label: string }) {
  const { t } = useTranslation();
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Role)} className={fieldClass}>
      <option value="viewer">{t("sharing.role.viewer")}</option>
      <option value="editor">{t("sharing.role.editor")}</option>
    </select>
  );
}

function OwnerPanel({
  unitId,
  shares,
}: {
  unitId: Id<"units">;
  shares: {
    _id: Id<"unitShares">;
    name: string;
    email: string | null;
    role: Role;
    pending: "noProfile" | "choosing" | null;
  }[];
}) {
  const { t } = useTranslation();
  const share = useMutation(api.sharing.share);
  const setRole = useMutation(api.sharing.setRole);
  const remove = useMutation(api.sharing.remove);
  const [email, setEmail] = useState("");
  const [role, setNewRole] = useState<Role>("viewer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    share({ unitId, email, role })
      .then(() => {
        track("unit_shared", { role });
        setEmail("");
      })
      .catch((err: unknown) => {
        const code = err instanceof ConvexError ? String(err.data) : null;
        setError(code === "noSuchUser" || code === "ownUnit" ? t(`sharing.error.${code}`) : t("sharing.error.other"));
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t("sharing.emailPlaceholder")}
            aria-label={t("sharing.email")}
            className={`${fieldClass} min-w-0 flex-1`}
          />
          <RoleSelect value={role} onChange={setNewRole} label={t("sharing.roleLabel")} />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {t("sharing.share")}
          </button>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <p className="text-xs text-gray-500">{t("sharing.roles")}</p>
      </form>
      {shares.length === 0 ? (
        <p className="text-sm text-gray-500">{t("sharing.notShared")}</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {shares.map((s) => (
            <li key={s._id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-gray-900">{s.name}</p>
                {s.email && s.email !== s.name && <p className="truncate text-xs text-gray-500">{s.email}</p>}
                {s.pending && <p className="text-xs text-amber-700">{t(`sharing.pending.${s.pending}`)}</p>}
              </div>
              <RoleSelect
                value={s.role}
                onChange={(r) => void setRole({ shareId: s._id, role: r })}
                label={t("sharing.roleFor", { name: s.name })}
              />
              <button
                onClick={() => void remove({ shareId: s._id })}
                aria-label={t("sharing.remove", { name: s.name })}
                title={t("sharing.remove", { name: s.name })}
                className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-red-600"
              >
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MemberPanel({
  unitId,
  role,
  ownerName,
  shareId,
  profileId,
  profileIds,
  onLeft,
}: {
  unitId: Id<"units">;
  role: Role;
  ownerName: string;
  shareId: Id<"unitShares">;
  profileId: Id<"profiles">;
  profileIds: Id<"profiles">[];
  onLeft: () => void;
}) {
  const { t } = useTranslation();
  const leave = useMutation(api.sharing.leave);
  const place = useMutation(api.sharing.place);
  const profiles = useQuery(api.profiles.list);
  const options = (profiles ?? []).filter((p) => profileIds.includes(p._id));
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-800">
        {t("sharing.sharedBy", { name: ownerName })} <SharedBadge role={role} />
      </p>
      <p className="text-sm text-gray-500">{t(`sharing.roleHelp.${role}`)}</p>
      {options.length > 1 && (
        <label className="block space-y-1 text-sm text-gray-700">
          <span>{t("sharing.inProfile")}</span>
          <select
            value={profileId}
            onChange={(e) => {
              const next = e.target.value as Id<"profiles">;
              void place({ shareId, profileId: next }).then(() => navigate(profilePath(next, { unitId })));
            }}
            className={`${fieldClass} w-full`}
          >
            {options.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="block text-xs text-gray-500">{t("sharing.moveHint")}</span>
        </label>
      )}
      <button
        onClick={() => {
          if (window.confirm(t("sharing.leaveConfirm"))) void leave({ unitId }).then(onLeft);
        }}
        className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-red-700 hover:bg-red-50"
      >
        {t("sharing.leave")}
      </button>
    </div>
  );
}

// "Viewer" / "Editor" next to a unit shared with the learner.
export function SharedBadge({ role, inverted = false }: { role: Role; inverted?: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
        inverted ? "bg-white/20 text-white" : role === "editor" ? "bg-violet-100 text-violet-700" : "bg-sky-100 text-sky-700"
      }`}
    >
      {t(`sharing.role.${role}`)}
    </span>
  );
}
