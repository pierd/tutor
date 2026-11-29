import { useTranslation } from "react-i18next";

// Who generated a reading text or sentence, in lists that mix the learner's
// own content with other members' of a shared unit.
export function AuthorTag({ mine, authorName }: { mine: boolean; authorName: string | null }) {
  const { t } = useTranslation();
  return (
    <span
      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
        mine ? "bg-gray-100 text-gray-600" : "bg-sky-50 text-sky-700"
      }`}
    >
      {mine ? t("sharing.yours") : t("sharing.by", { name: authorName })}
    </span>
  );
}
