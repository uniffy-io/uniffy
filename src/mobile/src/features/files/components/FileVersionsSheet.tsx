import React from "react";

import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { StatusPill } from "@shared/components/StatusPill";
import { formatDateShort } from "@shared/lib/dateFormatting";
import { ClockCounterClockwise } from "phosphor-react-native";
import { useRestoreFileVersion } from "@features/files/useFileMutations";
import { useFileVersions } from "@features/files/useFiles";

export function FileVersionsSheet({
  visible,
  onClose,
  fileId,
  currentVersion,
}: {
  visible: boolean;
  onClose: () => void;
  fileId: string;
  currentVersion: number;
}) {
  const query = useFileVersions(fileId, visible);
  const restore = useRestoreFileVersion();
  const versions = query.data ?? [];

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Version history" />
      {query.isPending ? (
        <LoadingState rows={3} leading="none" />
      ) : query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} retrying={query.isRefetching} />
      ) : versions.length === 0 ? (
        <EmptyState
          icon={ClockCounterClockwise}
          title="No earlier versions"
          text="A new upload of this file adds a version here."
        />
      ) : (
        <SheetScroll>
          {versions.map((version) => (
            <ListRow
              key={version.id}
              title={`Version ${version.versionNumber}`}
              subtitle={`${version.size}, ${formatDateShort(version.createdAt)}`}
              separator={false}
              trailing={
                version.versionNumber === currentVersion ? (
                  <StatusPill label="Current" tone="accent" />
                ) : (
                  <Button
                    label="Restore"
                    kind="secondary"
                    size="small"
                    accessibilityLabel={`Restore version ${version.versionNumber}`}
                    disabled={restore.isPending}
                    busy={restore.isPending && restore.variables?.versionId === version.id}
                    onPress={() =>
                      restore.mutate({ fileId, versionId: version.id }, { onSuccess: onClose })
                    }
                  />
                )
              }
            />
          ))}
        </SheetScroll>
      )}
    </BottomSheet>
  );
}
