import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";

// For one row of a SortableList (./Sortable.tsx): put `setNodeRef` (as ref)
// and `style` on the row's outer element and render `handle` inside it.
export function useSortableRow(id: string) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    ...(isDragging && { position: "relative", zIndex: 10, opacity: 0.8 }),
  };
  const handle = (
    <button
      type="button"
      {...attributes}
      {...listeners}
      aria-label={t("nav.reorder")}
      title={t("nav.reorder")}
      className="shrink-0 cursor-grab touch-none rounded px-0.5 text-gray-300 opacity-0 group-hover:opacity-100 hover:text-gray-600 focus-visible:opacity-100 active:cursor-grabbing [@media(hover:none)]:opacity-100"
    >
      <GripVertical size={14} />
    </button>
  );
  return { setNodeRef, style, handle, isDragging };
}
