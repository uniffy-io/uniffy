import React, { useEffect } from "react";
import { AccessibilityInfo } from "react-native";
import { ConnectError } from "@connectrpc/connect";
import { WarningCircle } from "phosphor-react-native";
import { StateMessage } from "@shared/components/EmptyState";
import { OfflineState } from "@shared/components/OfflineState";
import { useOffline } from "@shared/hooks/useOffline";
import { useRetry } from "@shared/hooks/useRetry";
import { isGone } from "@shared/lib/failedRead";

type ErrorStateProps = {
  title?: string;
  text?: string;
  /** Without it there is no button, for content that is gone. A promise keeps the button busy. */
  onRetry?: () => unknown;
  retrying?: boolean;
  secondaryAction?: { label: string; onPress: () => void };
};

function whyNotOpened(error: unknown): string {
  if (error instanceof ConnectError && !isGone(error))
    return "The server cannot be reached or has a problem. Try again in a moment.";
  return "It may be deleted or no longer shared with you.";
}

/** The error of a page about one item, which can also be gone for good. */
export function NotOpened({
  what,
  error,
  ...rest
}: {
  what: string;
  /** Of the read that should have brought the item. Without one the server answered with nothing. */
  error: unknown;
} & Pick<ErrorStateProps, "onRetry" | "retrying">) {
  return (
    <ErrorState title={`This ${what} could not be opened`} text={whyNotOpened(error)} {...rest} />
  );
}

/** Content did not load. An empty state in its place would read as "you have none". */
export function ErrorState({ secondaryAction, ...rest }: ErrorStateProps) {
  const offline = useOffline();
  if (offline) return <OfflineState secondaryAction={secondaryAction} />;
  return <Failure secondaryAction={secondaryAction} {...rest} />;
}

function Failure({
  title = "This could not be loaded",
  text = "Check your connection and try again.",
  onRetry,
  retrying,
  secondaryAction,
}: ErrorStateProps) {
  const [retry, pending] = useRetry(onRetry);
  const announcement = `${title}. ${text}`;
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);
  return (
    <StateMessage
      icon={WarningCircle}
      title={title}
      text={text}
      action={
        onRetry ? { label: "Try again", onPress: retry, busy: retrying || pending } : undefined
      }
      secondaryAction={secondaryAction}
      actionKind="secondary"
    />
  );
}
