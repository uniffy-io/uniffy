import React from "react";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { Button } from "@shared/components/Button";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { OFFLINE_TITLE, OfflineLine } from "@shared/components/OfflineState";
import { RetryLine } from "@shared/components/RetryLine";
import { useOffline } from "@shared/hooks/useOffline";
import { useRetry } from "@shared/hooks/useRetry";
import { readState } from "@shared/lib/failedRead";

type PartQuery = Parameters<typeof readState>[0] & { refetch: () => unknown };

/** One part of a page or a sheet whose read brought nothing so far. Draws nothing once it did. */
export function PartState({
  query,
  what,
  leading = "none",
  quiet = false,
}: {
  query: PartQuery;
  /** In plural, such as "Calendars". */
  what: string;
  leading?: React.ComponentProps<typeof LoadingState>["leading"];
  /** Says nothing while it loads, for a part that often has nothing to show. */
  quiet?: boolean;
}) {
  const offline = useOffline();
  switch (readState(query)) {
    case "ready":
      return null;
    case "error":
      return <RetryLine text={`${what} could not be loaded`} onRetry={query.refetch} />;
    case "loading":
      if (!quiet) return <LoadingState rows={2} leading={leading} part />;
      return offline ? <OfflineLine /> : null;
  }
}

/** Holds the place of a form row until its value or its choices are read. */
export function PartRow({
  title,
  icon,
  query,
  quiet = false,
}: {
  title: string;
  icon?: PhosphorIcon;
  query: PartQuery;
  quiet?: boolean;
}) {
  const offline = useOffline();
  const [retry, asking] = useRetry(query.refetch);
  const state = readState(query);
  if (state === "ready") return null;
  if (offline) return <ListRow icon={icon} title={title} value={OFFLINE_TITLE} />;
  if (state === "loading" && !asking)
    return quiet ? null : <ListRow icon={icon} title={title} value="Loading..." />;
  return (
    <ListRow
      icon={icon}
      title={title}
      subtitle="Could not be loaded"
      trailing={
        <Button
          size="small"
          kind="secondary"
          label="Try again"
          accessibilityLabel={`Try again. ${title} could not be loaded`}
          busy={asking}
          onPress={retry}
        />
      }
    />
  );
}
