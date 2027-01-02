import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { SheetHeader } from "@shared/components/SheetHeader";
import { MentionSheetScope } from "@shared/mentions/MentionSheet";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { GUTTER, SPACE } from "@theme/tokens";
import { formatMessageTime, type SerializedMessage } from "@features/chat/chatSerializer";
import { useMessageRevisions } from "@features/chat/useChat";

export function EditHistorySheet({
  message,
  onClose,
}: {
  message: SerializedMessage | null;
  onClose: () => void;
}) {
  const revisionsQuery = useMessageRevisions(message?.channelId, message?.id);
  const revisions = revisionsQuery.data;

  return (
    <BottomSheet visible={!!message} onClose={onClose}>
      <MentionSheetScope>
        <SheetHeader title="Edit history" />
        <SheetScroll contentContainerStyle={styles.content}>
          {message ? (
            <Version
              label={`Current, since ${formatMessageTime(message.editedAtSeconds ?? 0)}`}
              content={message.content}
            />
          ) : null}
          {revisionsQuery.isError ? (
            <ErrorState
              title="Edit history could not be loaded"
              onRetry={() => void revisionsQuery.refetch()}
              retrying={revisionsQuery.isFetching}
            />
          ) : revisions === undefined ? (
            <LoadingState rows={2} leading="none" part />
          ) : revisions.length === 0 ? (
            <AppText variant="subhead" tone="secondary">
              No earlier versions recorded.
            </AppText>
          ) : (
            [...revisions]
              .reverse()
              .map((revision) => (
                <Version
                  key={revision.revisionNo}
                  label={`${revision.revisionNo === 1 ? "Original" : "Earlier"}, until ${formatMessageTime(revision.editedAtSeconds)}`}
                  content={revision.content}
                />
              ))
          )}
        </SheetScroll>
      </MentionSheetScope>
    </BottomSheet>
  );
}

function Version({ label, content }: { label: string; content: string }) {
  const fills = useFills();
  return (
    <View style={[styles.version, { backgroundColor: fills.group }]}>
      <AppText variant="footnote" weight="semibold" tone="secondary" style={styles.label}>
        {label}
      </AppText>
      <SurfaceLevelContext.Provider value={fills.groupLevel}>
        <MarkdownRenderer content={content} density="message" />
      </SurfaceLevelContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm, gap: SPACE.sm },
  version: { borderRadius: 16, borderCurve: "continuous", padding: SPACE.md },
  label: { marginBottom: SPACE.xs },
});
