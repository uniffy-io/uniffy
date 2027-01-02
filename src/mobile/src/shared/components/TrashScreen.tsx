import React from "react";
import { Trash } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListRow } from "@shared/components/ListRow";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { formatRelativeSeconds } from "@shared/lib/dateFormatting";
import { NextPage } from "@shared/components/NextPage";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";

export type TrashEntry = {
  key: string;
  title: string;
  leading: React.ReactNode;
  /** Size or number of items, before the time of deletion. */
  detail?: string;
  /** Epoch seconds. */
  deletedAt?: number;
  actions: ActionItem[];
};

type TrashScreenProps = {
  entries: TrashEntry[];
  subtitle?: string;
  state: "loading" | "error" | "ready";
  onRetry: () => void;
  emptyText: string;
  /** What emptying deletes, for example "12 items in the trash". It begins a sentence. */
  everything: string;
  onEmptyTrash: () => void;
  emptying: boolean;
  /** Pages behind the shown rows exist. */
  hasMore: boolean;
  onLoadMore: () => void;
  loadingMore: boolean;
  loadMoreFailed?: boolean;
  onRetryMore?: () => void;
  refreshing: boolean;
  onRefresh: () => void;
};

function subtitleOf({ detail, deletedAt }: TrashEntry): string | undefined {
  const deleted = deletedAt ? `eleted ${formatRelativeSeconds(deletedAt).toLowerCase()}` : null;
  if (detail && deleted) return `${detail}, d${deleted}`;
  return deleted ? `D${deleted}` : detail;
}

/** What was deleted in one domain. Rows come back or go for good through their actions. */
export function TrashScreen({
  entries,
  subtitle,
  state,
  onRetry,
  emptyText,
  everything,
  onEmptyTrash,
  emptying,
  hasMore,
  onLoadMore,
  loadingMore,
  loadMoreFailed = false,
  onRetryMore,
  refreshing,
  onRefresh,
}: TrashScreenProps) {
  const sheet = useSheetTarget<TrashEntry>();
  const isEmpty = entries.length === 0 && !hasMore;

  return (
    <Screen
      header={
        <ScreenHeader
          title="Trash"
          subtitle={isEmpty ? undefined : subtitle}
          menu={[
            {
              items: [
                {
                  key: "empty",
                  label: "Empty trash",
                  icon: HEADER_ICONS.trash,
                  destructive: true,
                  disabled: isEmpty || emptying,
                  onPress: () =>
                    confirmDestructive({
                      title: "Empty trash",
                      message: `${everything} will be deleted for good. This cannot be undone.`,
                      confirmLabel: "Empty trash",
                      onConfirm: onEmptyTrash,
                    }),
                },
              ],
            },
          ]}
        />
      }
    >
      <ScreenList
        data={entries}
        keyExtractor={(entry) => entry.key}
        renderItem={({ item }) => (
          <ListRow
            leading={item.leading}
            title={item.title}
            subtitle={subtitleOf(item)}
            onPress={() => sheet.open(item)}
            onMore={() => sheet.open(item)}
          />
        )}
        state={state}
        onRetry={onRetry}
        empty={
          isEmpty ? <EmptyState icon={Trash} title="Trash is empty" text={emptyText} /> : undefined
        }
        refresh={{ refreshing, onRefresh }}
        onEndReached={onLoadMore}
        onEndReachedThreshold={0.5}
        ListFooterComponent={
          <NextPage loading={loadingMore} failed={loadMoreFailed} onRetry={onRetryMore} />
        }
      />

      <ActionSheet
        visible={sheet.visible}
        onClose={sheet.close}
        title={sheet.target?.title ?? ""}
        subtitle={sheet.target ? subtitleOf(sheet.target) : undefined}
        leading={sheet.target?.leading}
        actions={sheet.target?.actions ?? []}
      />
    </Screen>
  );
}
