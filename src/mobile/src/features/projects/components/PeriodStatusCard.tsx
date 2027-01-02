import React, { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSectionLabel } from "@shared/components/SheetSection";
import { TextField } from "@shared/components/TextField";
import { useDirectory } from "@shared/directory/useDirectory";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { tellIfOffline } from "@shared/lib/alertFailure";
import { GUTTER, SPACE } from "@theme/tokens";
import { SheetStatusChip } from "@features/projects/components/SheetStatusChip";
import { formatMinutes } from "@features/projects/timeFormatting";
import type { SerializedTimesheet } from "@features/projects/timeSerializer";
import { canRecall, periodLabel, sheetSummary } from "@features/projects/timesheetStatus";

// The keyboard lifts the sheet over a few frames; scrolling before it settles lands short.
const KEYBOARD_SETTLE_MS = 250;

/** Sends the period to one reviewer, picked when the person has several. */
function SubmitTimesheetSheet({
  visible,
  sheet,
  busy,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  sheet: SerializedTimesheet;
  busy: boolean;
  onClose: () => void;
  onSubmit: (comment: string, reviewerUserId?: string) => void;
}) {
  const scroll = useRef<ScrollView>(null);
  const reviewerIds = sheet.reviewerUserIds;
  const { byId } = useDirectory(reviewerIds);
  const [reviewerId, setReviewerId] = useState(reviewerIds[0] ?? "");
  const [comment, setComment] = useState("");

  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setReviewerId(reviewerIds[0] ?? "");
    setComment("");
  }
  if (!visible && open) setOpen(false);

  const nameOf = (id: string) => byId.get(id)?.name ?? "Reviewer";

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Submit timesheet"
        subtitle={`${periodLabel(sheet)}, ${formatMinutes(sheet.totalMinutes)} of ${formatMinutes(sheet.requiredMinutes)} logged`}
        busy={busy}
        actions={[
          {
            label: "Submit",
            onPress: () => onSubmit(comment.trim(), reviewerId || undefined),
            disabled: busy,
          },
        ]}
      />
      <SheetScroll ref={scroll} style={styles.scroll} contentContainerStyle={styles.sheetBody}>
        <View>
          <SheetSectionLabel title="Reviewer" style={styles.inset} />
          {reviewerIds.map((id) => (
            <SheetRow
              key={id}
              leading={<Avatar name={nameOf(id)} avatarUrl={byId.get(id)?.avatarUrl} size={40} />}
              title={nameOf(id)}
              selected={reviewerIds.length > 1 && id === reviewerId}
              onPress={() => setReviewerId(id)}
            />
          ))}
          {reviewerIds.length === 1 ? null : (
            <AppText variant="footnote" tone="secondary" style={[styles.inset, styles.hint]}>
              {reviewerIds.length === 0
                ? "Nobody is named as your reviewer, so the organization admins review it."
                : "Only the reviewer you pick is notified. Your other reviewers can still see it."}
            </AppText>
          )}
        </View>

        <TextField
          label="Note for your reviewer (optional)"
          value={comment}
          onChangeText={setComment}
          onFocus={() =>
            setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), KEYBOARD_SETTLE_MS)
          }
          placeholder="Anything they should know"
          multiline
          style={styles.inset}
          testID="submit-note"
        />
      </SheetScroll>
    </BottomSheet>
  );
}

type PeriodProps = {
  sheet: SerializedTimesheet;
  /** The days the page already names. A period with the same bounds is not named again. */
  shownRange: string;
  busy: boolean;
};

/** Quiet while the period runs. Once it is over, sending it is what is left to do. */
export function SubmitPeriodButton({
  sheet,
  shownRange,
  busy,
  over,
  onSubmit,
}: PeriodProps & {
  over: boolean;
  onSubmit: (comment: string, reviewerUserId?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const period = periodLabel(sheet);
  const verb = sheet.status === "rejected" ? "Submit again" : "Submit";
  return (
    <>
      <Button
        kind={over ? "primary" : "secondary"}
        size="small"
        label={period === shownRange ? verb : `${verb} ${period}`}
        onPress={() => setOpen(true)}
        busy={busy}
        testID="period-submit"
      />
      <SubmitTimesheetSheet
        visible={open}
        sheet={sheet}
        busy={busy}
        onClose={() => setOpen(false)}
        onSubmit={(comment, reviewerUserId) => {
          if (tellIfOffline("Could not submit")) return;
          setOpen(false);
          onSubmit(comment, reviewerUserId);
        }}
      />
    </>
  );
}

/** What happened to a period after it was sent, or why its hours cannot change. */
export function PeriodStatusCard({
  sheet,
  shownRange,
  busy,
  onRecall,
}: PeriodProps & { onRecall: () => void }) {
  const { byId } = useDirectory(sheet.submittedToUserId ? [sheet.submittedToUserId] : []);
  const sentTo = sheet.submittedToUserId ? byId.get(sheet.submittedToUserId)?.name : undefined;
  const { label, tone, detail } = sheetSummary(sheet, sentTo);
  const period = periodLabel(sheet);

  const recall = () =>
    confirmDestructive({
      title: "Recall timesheet",
      message: `Take ${period} back from review so you can change it?`,
      confirmLabel: "Recall",
      onConfirm: onRecall,
    });

  return (
    <ListGroup testID="period-status">
      <View style={styles.block}>
        <View style={styles.head}>
          <SheetStatusChip
            label={label}
            tone={tone}
            status={sheet.status}
            locked={sheet.locked}
            periodClosed={sheet.periodClosed}
            testID="period-status-chip"
          />
          {period === shownRange ? null : (
            <AppText variant="footnote" tone="secondary">
              {period}
            </AppText>
          )}
        </View>
        <AppText variant="subhead" tone="secondary" testID="period-status-detail">
          {detail}
        </AppText>
        {canRecall(sheet) ? (
          <Button
            kind="secondary"
            size="small"
            label="Recall"
            onPress={recall}
            busy={busy}
            style={styles.action}
            testID="period-recall"
          />
        ) : null}
      </View>
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  block: { gap: SPACE.sm, padding: GUTTER },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  action: { alignSelf: "flex-start", marginTop: SPACE.xs },
  scroll: { flexShrink: 1 },
  sheetBody: { gap: SPACE.xl, paddingTop: SPACE.xs, paddingBottom: SPACE.lg },
  inset: { paddingHorizontal: GUTTER },
  hint: { marginTop: SPACE.xs },
});
