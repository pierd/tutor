import { useState } from "react";
import { useMutation } from "convex/react";
import { useTranslation } from "react-i18next";
import { Users } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { useQuery } from "../lib/useQuery";
import { navigate } from "../lib/router";
import { profilePath } from "../lib/routes";
import { SharedBadge } from "./ShareUnit";

// Units shared with the learner that could go into several of their
// profiles: shown in each of those profiles until they pick one.
export function PendingShares({ profile }: { profile: Doc<"profiles"> }) {
  const pending = useQuery(api.sharing.pendingForMe, {});
  const profiles = useQuery(api.profiles.list);
  const here = (pending ?? []).filter((p) => p.profileIds.includes(profile._id));
  if (here.length === 0 || !profiles) return null;
  return (
    <div className="space-y-2">
      {here.map((share) => (
        <PendingShare
          key={share.shareId}
          share={share}
          current={profile._id}
          options={profiles.filter((p) => share.profileIds.includes(p._id))}
        />
      ))}
    </div>
  );
}

function PendingShare({
  share,
  current,
  options,
}: {
  share: { shareId: Id<"unitShares">; unitTitle: string; ownerName: string; role: "viewer" | "editor" };
  current: Id<"profiles">;
  options: Doc<"profiles">[];
}) {
  const { t } = useTranslation();
  const place = useMutation(api.sharing.place);
  const [profileId, setProfileId] = useState<Id<"profiles">>(current);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm">
      <p className="flex flex-wrap items-center gap-1.5 text-gray-800">
        <Users size={14} className="shrink-0" />
        {t("sharing.pendingPrompt", { name: share.ownerName, title: share.unitTitle })}
        <SharedBadge role={share.role} />
      </p>
      <div className="flex gap-2">
        <select
          aria-label={t("sharing.pickProfile")}
          value={profileId}
          onChange={(e) => setProfileId(e.target.value as Id<"profiles">)}
          className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm"
        >
          {options.map((p) => (
            <option key={p._id} value={p._id}>
              {p.name}
            </option>
          ))}
        </select>
        <button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void place({ shareId: share.shareId, profileId })
              .then(() => {
                if (profileId !== current) navigate(profilePath(profileId));
              })
              .finally(() => setBusy(false));
          }}
          className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {t("sharing.add")}
        </button>
      </div>
    </div>
  );
}
