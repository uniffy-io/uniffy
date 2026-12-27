import { memo, useCallback, useMemo, type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Plus } from "@phosphor-icons/react";
import { Virtuoso, type Components } from "react-virtuoso";
import { cn } from "@/shared/utils/cn";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { LAYOUT } from "@/features/projects/constants";
import { useRevealedCount } from "@/features/projects/hooks/useRevealedCount";
import type { StatusPaint } from "@/features/projects/utils/statusPaint";
import type { GroupSum } from "@/features/projects/utils/groupTasks";
import type { Task, SelectOption } from "@/features/projects/types";
import { GroupHeaderStats } from "@/features/projects/components/views/GroupHeaderLabel";
import { TaskCard } from "@/features/projects/components/views/board/TaskCard";
import { buildLaneCardId } from "@/features/projects/components/views/board/boardDropIds";

const CARDS_AHEAD_PX = 600;

interface BoardColumnProps {
  label: string;
  paint: StatusPaint;
  tasks: Task[];
  priorityOptions: SelectOption[];
  onTaskClick: (taskId: string) => void;
  onAddTask?: () => void;
  projectSlug: string;
  reparentHintActive?: boolean;
  activeDragTaskId?: string | null;
  dropId: string;
  dropDisabled?: boolean;
  /** Lane the cards are drawn in, so a task shown in two lanes gets two drag ids. */
  laneKey: string;
  sums?: readonly GroupSum[];
  /** A column inside a lane has no header or scroller of its own; the board scrolls it. */
  inLane?: boolean;
}

function CardListEdge() {
  return <div className="h-2" />;
}

const LIST_COMPONENTS: Components<Task> = { Header: CardListEdge };

const NO_SUMS: readonly GroupSum[] = [];

export const BoardColumn = memo(function BoardColumn({
  label,
  paint,
  tasks,
  priorityOptions,
  onTaskClick,
  onAddTask,
  projectSlug,
  reparentHintActive = false,
  activeDragTaskId = null,
  dropId,
  dropDisabled = false,
  laneKey,
  sums = NO_SUMS,
  inLane = false,
}: BoardColumnProps) {
  const { isMobile } = useBreakpoint();
  const { setNodeRef, isOver } = useDroppable({ id: dropId, disabled: dropDisabled });
  const cardIds = useMemo(
    () => tasks.map((task) => buildLaneCardId(laneKey, task.id)),
    [tasks, laneKey],
  );
  const priorityById = useMemo(
    () => new Map(priorityOptions.map((option) => [option.id, option])),
    [priorityOptions],
  );
  const cardKey = useCallback(
    (_index: number, task: Task) => buildLaneCardId(laneKey, task.id),
    [laneKey],
  );
  const renderCard = useCallback(
    (_index: number, task: Task): ReactNode => (
      // Padding, not a margin: the list measures the box and a margin would fall outside it.
      <div className="px-2 pb-2">
        <TaskCard
          sortableId={buildLaneCardId(laneKey, task.id)}
          task={task}
          priorityOption={task.priority ? priorityById.get(task.priority) : undefined}
          onOpen={onTaskClick}
          projectSlug={projectSlug}
          reparentHintActive={
            reparentHintActive && activeDragTaskId !== null && activeDragTaskId !== task.id
          }
        />
      </div>
    ),
    [laneKey, priorityById, onTaskClick, projectSlug, reparentHintActive, activeDragTaskId],
  );

  let cards: ReactNode;
  if (tasks.length === 0) {
    cards = (
      <div className="p-2">
        <div className="flex items-center justify-center h-24 text-sm text-muted-foreground border-2 border-dashed border-border rounded-lg">
          {dropDisabled ? "Row and column must match" : "Drop tasks here"}
        </div>
      </div>
    );
  } else if (inLane) {
    cards = <LaneCards tasks={tasks} cardKey={cardKey} renderCard={renderCard} />;
  } else {
    cards = (
      <Virtuoso
        className="h-full"
        data={tasks}
        components={LIST_COMPONENTS}
        computeItemKey={cardKey}
        itemContent={renderCard}
        defaultItemHeight={LAYOUT.BOARD_CARD_ESTIMATED_HEIGHT}
        increaseViewportBy={CARDS_AHEAD_PX}
      />
    );
  }

  return (
    <div
      className="flex-shrink-0 flex flex-col bg-muted/30 dark:bg-muted/60 rounded-lg"
      style={{ width: isMobile ? 280 : LAYOUT.BOARD_COLUMN_WIDTH }}
    >
      {!inLane && (
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border min-w-0">
          <div
            className="w-2.5 h-2.5 rounded-full flex-shrink-0"
            style={{ background: paint.gradient }}
          />
          <span className="font-medium text-sm text-foreground truncate shrink-0 max-w-[50%]">
            {label}
          </span>
          <GroupHeaderStats count={tasks.length} sums={sums} />
        </div>
      )}

      <div
        ref={setNodeRef}
        className={cn(
          "flex-1",
          inLane ? "min-h-[200px]" : "min-h-0",
          isOver && "bg-primary/5 ring-2 ring-primary/20 ring-inset rounded",
        )}
      >
        <SortableContext items={cardIds} strategy={verticalListSortingStrategy}>
          {cards}
        </SortableContext>
      </div>

      {!inLane && onAddTask && (
        <button
          type="button"
          onClick={onAddTask}
          className="flex items-center gap-1.5 px-3 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors border-t border-border"
        >
          <Plus size={14} />
          <span>Add task</span>
        </button>
      )}
    </div>
  );
});

interface LaneCardsProps {
  tasks: Task[];
  cardKey: (index: number, task: Task) => string;
  renderCard: (index: number, task: Task) => ReactNode;
}

/**
 * Lane columns share the board's scroller, where a virtual list per column would each correct the
 * same scroll position. Cards mount in batches as their end comes near the viewport instead.
 */
function LaneCards({ tasks, cardKey, renderCard }: LaneCardsProps) {
  const { count, endRef } = useRevealedCount(tasks.length);
  return (
    <div className="pt-2">
      {tasks.slice(0, count).map((task, index) => (
        <div key={cardKey(index, task)}>{renderCard(index, task)}</div>
      ))}
      {count < tasks.length && <div ref={endRef} className="h-px" />}
    </div>
  );
}
