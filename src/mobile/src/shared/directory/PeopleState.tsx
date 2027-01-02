import React from "react";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { RetryLine } from "@shared/components/RetryLine";

const FAILED = "People could not be loaded";

/** In place of the people a picker has not read. Without it the list would say that nobody fits. */
export function PeopleState({
  failed,
  onRetry,
  part = false,
}: {
  failed: boolean;
  onRetry: () => unknown;
  /** Other rows stand above it. */
  part?: boolean;
}) {
  if (!failed) return <LoadingState rows={4} leading="person" part={part} />;
  return part ? (
    <RetryLine text={FAILED} onRetry={onRetry} />
  ) : (
    <ErrorState title={FAILED} onRetry={onRetry} />
  );
}
