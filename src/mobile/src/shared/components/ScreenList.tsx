import React, { isValidElement, useImperativeHandle, useRef } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import type { FlatListProps } from "react-native";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { OfflineState } from "@shared/components/OfflineState";
import { RowsEnd } from "@shared/components/Rows";
import { usePageScrollProps, useScrollToStart } from "@shared/components/scrollInsets";
import type { Refresh } from "@shared/components/scrollInsets";
import { useScreenScroll } from "@shared/components/screenState";
import { useOffline } from "@shared/hooks/useOffline";

type ScreenListProps<Item> = Omit<
  FlatListProps<Item>,
  "refreshControl" | "refreshing" | "onRefresh" | "ListEmptyComponent" | "horizontal"
> & {
  /** A `ControlRow`. It is the first thing in the list and scrolls away. */
  controlRow?: React.ReactNode;
  state?: "loading" | "error" | "ready";
  onRetry?: () => void;
  /** An `EmptyState`, shown when the list is ready and has no items. */
  empty?: React.ReactNode;
  loading?: React.ReactNode;
  error?: React.ReactNode;
  refresh?: Refresh;
  ref?: React.Ref<FlatList<Item>>;
};

/** The body of every screen that is a list, with its loading, empty and error states. */
export function ScreenList<Item>({
  controlRow,
  state = "ready",
  onRetry,
  empty,
  loading,
  error,
  refresh,
  data,
  ListHeaderComponent: Header,
  ListFooterComponent: Footer,
  contentContainerStyle,
  onScroll,
  ref,
  ...rest
}: ScreenListProps<Item>) {
  const list = useRef<FlatList<Item>>(null);
  useImperativeHandle(ref, () => list.current as FlatList<Item>, []);
  useScrollToStart(list);
  const { contentBottom, scrollProps } = usePageScrollProps(refresh);
  const header = Header ? isValidElement(Header) ? Header : <Header /> : null;
  const footer = Footer ? isValidElement(Footer) ? Footer : <Footer /> : null;
  const offline = useOffline();
  const placeholder = {
    loading: offline ? <OfflineState /> : (loading ?? <LoadingState />),
    error: error ?? <ErrorState onRetry={onRetry} />,
    ready: empty ?? null,
  }[state];
  return (
    <FlatList
      {...scrollProps}
      {...rest}
      ref={list}
      data={state === "ready" ? data : []}
      onScroll={useScreenScroll(onScroll)}
      ListHeaderComponent={
        controlRow || header ? (
          <>
            {controlRow}
            {header}
          </>
        ) : undefined
      }
      ListEmptyComponent={
        placeholder ? <View style={styles.placeholder}>{placeholder}</View> : undefined
      }
      ListFooterComponent={
        <>
          <RowsEnd />
          {footer}
        </>
      }
      contentContainerStyle={[{ flexGrow: 1, paddingBottom: contentBottom }, contentContainerStyle]}
    />
  );
}

const styles = StyleSheet.create({ placeholder: { flexGrow: 1 } });
