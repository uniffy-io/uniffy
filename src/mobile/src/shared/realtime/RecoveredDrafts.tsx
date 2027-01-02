import React, { useState } from "react";
import { Share, StyleSheet, View } from "react-native";
import { CaretRight, ClockCounterClockwise } from "phosphor-react-native";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const countLabel = (count: number) =>
  count === 1 ? "1 recovered draft" : `${count} recovered drafts`;

/** A line in the page that says this device kept text the document does not have. */
export function RecoveredDraftsNotice({ count, onPress }: { count: number; onPress: () => void }) {
  const T = useTheme();
  if (count === 0) return null;
  return (
    <Touch
      onPress={onPress}
      accessibilityHint="Shows the text kept on this device"
      style={[styles.notice, { backgroundColor: T.surface }]}
    >
      <ClockCounterClockwise size={20} color={T.textDim} />
      <AppText variant="subhead" weight="semibold" style={styles.noticeText}>
        {countLabel(count)}
      </AppText>
      <CaretRight size={16} color={T.textDim} />
    </Touch>
  );
}

/** Text kept on this device that never reached the document. */
export function RecoveredDrafts<Draft extends { id: string; text: string }>({
  visible,
  onClose,
  drafts,
  editable,
  replaces = false,
  onRestore,
  onDiscard,
}: {
  visible: boolean;
  onClose: () => void;
  drafts: readonly Draft[];
  editable: boolean;
  /** An inserted draft takes the place of the text. */
  replaces?: boolean;
  onRestore: (draft: Draft) => Promise<void>;
  onDiscard: (id: string) => Promise<void>;
}) {
  const T = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch {
      setError("Could not update stored draft. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <BottomSheet visible={visible && drafts.length > 0} onClose={onClose}>
      <SheetHeader
        title="Recovered drafts"
        subtitle={`Text kept on this device. Insert ${replaces ? "puts it in place of" : "adds it after"} the current text.`}
        busy={busy}
      />
      <SheetScroll contentContainerStyle={styles.list}>
        {error ? (
          <AnnouncedText style={[TYPE.subhead, { color: T.red }]}>{error}</AnnouncedText>
        ) : null}
        {drafts.map((draft) => (
          <DraftCard key={draft.id} text={draft.text}>
            {editable ? (
              <Button
                size="small"
                label="Insert"
                disabled={busy}
                onPress={() => void run(() => onRestore(draft))}
              />
            ) : null}
            <Button
              size="small"
              kind="plain"
              label="Export"
              disabled={busy}
              onPress={() =>
                void run(async () => {
                  await Share.share({ title: "Recovered draft", message: draft.text });
                })
              }
            />
            <Button
              size="small"
              kind="plain"
              label="Discard"
              disabled={busy}
              onPress={() => void run(() => onDiscard(draft.id))}
            />
          </DraftCard>
        ))}
      </SheetScroll>
    </BottomSheet>
  );
}

function DraftCard({ text, children }: { text: string; children: React.ReactNode }) {
  const fills = useFills();
  return (
    <View style={[styles.card, { backgroundColor: fills.group }]}>
      <AppText variant="callout" selectable>
        {text || "Empty draft"}
      </AppText>
      <View style={styles.actions}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: perPlatform(TOUCH),
    paddingHorizontal: GUTTER,
    marginBottom: SPACE.lg,
    borderRadius: RADIUS.card.android,
    borderCurve: "continuous",
  },
  noticeText: { flex: 1 },
  list: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm, gap: SPACE.md },
  card: {
    gap: SPACE.md,
    padding: SPACE.lg,
    borderRadius: RADIUS.card.android,
    borderCurve: "continuous",
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs },
});
