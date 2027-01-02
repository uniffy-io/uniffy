import React from "react";
import { StyleSheet, View } from "react-native";
import { LoadingState } from "@shared/components/LoadingState";
import { NextPage } from "@shared/components/NextPage";
import { RetryLine } from "@shared/components/RetryLine";
import { JUMP_SPACE } from "@features/chat/components/JumpToLatest";

type HeadState = {
  /** The list holds own messages alone, since the conversation itself did not arrive yet. */
  missesHistory: boolean;
  isError: boolean;
  isLoadingOlder: boolean;
  refetch: () => unknown;
};

/** Above the oldest message of a conversation. */
export function OlderEnd({
  head,
  olderFailed,
  onLoadOlder,
}: {
  head: HeadState;
  olderFailed: boolean;
  onLoadOlder: () => void;
}) {
  if (head.missesHistory)
    return head.isError ? (
      <RetryLine text="Earlier messages could not be loaded" onRetry={head.refetch} />
    ) : (
      <LoadingState rows={6} leading="person" part />
    );
  if (olderFailed && !head.isLoadingOlder)
    return <RetryLine text="More messages could not be loaded" onRetry={onLoadOlder} />;
  return <NextPage loading={head.isLoadingOlder} />;
}

/** Below the last message while the part around the first unread one is shown. */
export function NewerEnd({
  loading,
  failed,
  onRetry,
}: {
  loading: boolean;
  failed: boolean;
  onRetry: () => unknown;
}) {
  if (failed) return <RetryLine text="More messages could not be loaded" onRetry={onRetry} />;
  return loading ? <NextPage loading /> : <View style={styles.jumpSpace} />;
}

const styles = StyleSheet.create({ jumpSpace: { height: JUMP_SPACE } });
