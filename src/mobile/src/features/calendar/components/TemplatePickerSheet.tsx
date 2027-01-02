import React from "react";

import { Copy } from "phosphor-react-native";
import type { SerializedTemplate } from "@features/calendar/calendarSerializer";
import { durationLabel } from "@features/calendar/eventTimes";
import { useEventTemplates } from "@features/calendar/useCalendar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";

export function TemplatePickerSheet({
  visible,
  onClose,
  onApply,
}: {
  visible: boolean;
  onClose: () => void;
  onApply: (template: SerializedTemplate) => void;
}) {
  const templates = useEventTemplates();
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Use a template" />
      <SheetScroll>
        {templates.isPending ? <LoadingState rows={3} leading="none" /> : null}
        {templates.isLoadingError ? <ErrorState onRetry={() => void templates.refetch()} /> : null}
        {templates.data?.length === 0 ? (
          <EmptyState
            icon={Copy}
            title="No templates yet"
            text="Save an event as a template to find it here."
          />
        ) : null}
        {templates.data?.map((template) => (
          <SheetRow
            key={template.id}
            icon={Copy}
            title={template.title}
            subtitle={[durationLabel(template.durationMinutes), template.location]
              .filter(Boolean)
              .join(" \u00b7 ")}
            onPress={() => {
              onApply(template);
              onClose();
            }}
          />
        ))}
      </SheetScroll>
    </BottomSheet>
  );
}
