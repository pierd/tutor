import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";

// Drag-and-drop reordering for the sidebar (units, and lessons in a unit).
// Rows are dragged by a handle so clicking the row still navigates; the
// keyboard works too (focus the handle, space, arrows, space). Rows use
// useSortableRow.

export function SortableList<Id extends string>({
  ids,
  titleOf,
  onMove,
  children,
}: {
  ids: Id[];
  titleOf: (id: Id) => string;
  // `index` is the 0-based position the item was dropped at.
  onMove: (id: Id, index: number) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const title = (id: UniqueIdentifier) => titleOf(id as Id);
  const position = (id: UniqueIdentifier | undefined) => ({
    position: ids.indexOf(id as Id) + 1,
    count: ids.length,
  });
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("nav.dragStart", { title: title(active.id) }),
    onDragOver: ({ active, over }) =>
      over ? t("nav.dragOver", { title: title(active.id), ...position(over.id) }) : undefined,
    onDragEnd: ({ active, over }) =>
      over ? t("nav.dragEnd", { title: title(active.id), ...position(over.id) }) : undefined,
    onDragCancel: ({ active }) => t("nav.dragCancel", { title: title(active.id) }),
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const index = ids.indexOf(over.id as Id);
    if (index !== -1) onMove(active.id as Id, index);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t("nav.dragInstructions") } }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}
