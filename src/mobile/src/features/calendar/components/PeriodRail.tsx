import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, View, useWindowDimensions } from "react-native";
import type { ListRenderItemInfo } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import * as Haptics from "expo-haptics";
import type { WeekStartDay } from "@core/datetimePrefs";
import {
  buildRailItems,
  RAIL_GAP,
  railAccessibilityLabel,
  railAnchorKey,
  railKeyFor,
  railPlace,
  railStartIndex,
  railUnitFor,
} from "@features/calendar/periodRail";
import type { CalendarView, RailItem, RailUnit } from "@features/calendar/periodRail";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { withAlpha } from "@theme/colorUtils";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const EDGE = SPACE.sm;
const FADE_START = { x: 0, y: 0 };
const FADE_END = { x: 1, y: 0 };

/** The days, weeks or months around the one in view, for a jump to any of them. */
export function PeriodRail({
  view,
  date,
  today,
  weekStartsOn,
  onSelect,
}: {
  view: CalendarView;
  date: Date;
  today: Date;
  weekStartsOn: WeekStartDay;
  onSelect: (item: RailItem) => void;
}) {
  const { background } = useFills();
  const window = useWindowDimensions();
  const fontScale = Math.min(window.fontScale, CHROME_MAX_FONT_SCALE);
  const list = useRef<FlatList<RailItem>>(null);
  const centered = useRef(false);
  const [width, setWidth] = useState(0);

  const unit = railUnitFor(view);
  const activeKey = railKeyFor(unit, date, weekStartsOn);
  const anchorKey = railAnchorKey(unit, date, weekStartsOn);
  const place = railPlace(unit, fontScale, width);
  const items = useMemo(
    () => buildRailItems({ unit, anchorKey, today, weekStartsOn, place }),
    [unit, anchorKey, today, weekStartsOn, place],
  );
  const startIndex = useMemo(
    () =>
      railStartIndex(
        items,
        items.findIndex((item) => item.key === activeKey),
        width,
      ),
    [items, activeKey, width],
  );
  // The rail always rests on the start of an item, so none is cut at either end.
  const stops = useMemo(() => items.map((item) => item.offset), [items]);

  useEffect(() => {
    list.current?.scrollToOffset({ offset: stops[startIndex], animated: centered.current });
    centered.current = width > 0;
  }, [stops, startIndex, width]);

  const press = useCallback(
    (item: RailItem) => {
      Haptics.selectionAsync().catch(() => {});
      onSelect(item);
    },
    [onSelect],
  );
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<RailItem>) => (
      <RailPill item={item} unit={unit} selected={item.key === activeKey} onPress={press} />
    ),
    [unit, activeKey, press],
  );

  return (
    <View style={styles.rail} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 ? (
        <FlatList
          ref={list}
          data={items}
          horizontal
          style={styles.list}
          contentContainerStyle={styles.items}
          showsHorizontalScrollIndicator={false}
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          getItemLayout={(data, index) => ({
            length: data?.[index]?.width ?? 0,
            offset: data?.[index]?.offset ?? 0,
            index,
          })}
          snapToOffsets={stops}
          decelerationRate="fast"
          initialScrollIndex={startIndex}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={5}
          removeClippedSubviews
        />
      ) : null}
      <LinearGradient
        pointerEvents="none"
        colors={[background, withAlpha(background, 0)]}
        start={FADE_START}
        end={FADE_END}
        style={styles.fade}
      />
    </View>
  );
}

const RailPill = React.memo(function RailPill({
  item,
  unit,
  selected,
  onPress,
}: {
  item: RailItem;
  unit: RailUnit;
  selected: boolean;
  onPress: (item: RailItem) => void;
}) {
  const T = useTheme();
  const ink = selected ? T.onAccent : item.isToday ? T.accentText : T.text;
  const quietInk = selected ? T.onAccent : item.isToday ? T.accentText : T.textDim;
  return (
    <View style={[styles.item, { width: item.width }]}>
      {item.marker ? (
        <AppText
          variant="caption"
          tone="secondary"
          weight="semibold"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={[styles.marker, { width: item.markerWidth }]}
        >
          {item.marker}
        </AppText>
      ) : null}
      <Touch
        onPress={() => onPress(item)}
        hitSlop={{ top: 4, bottom: 4, left: RAIL_GAP / 2, right: RAIL_GAP / 2 }}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={railAccessibilityLabel(unit, item)}
        style={[styles.pill, selected && { backgroundColor: T.accent }]}
      >
        <AppText
          variant="caption"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={{ color: quietInk }}
        >
          {item.caption}
        </AppText>
        <AppText
          // A week is two numbers, and three of them have to fit on a small phone.
          variant={unit === "week" ? "subhead" : "headline"}
          weight="semibold"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={[styles.primary, { color: ink }]}
        >
          {item.primary}
        </AppText>
      </Touch>
    </View>
  );
});

const styles = StyleSheet.create({
  rail: { flex: 1, minWidth: 0 },
  // Items fade out in the gap beside the chip, so the first one stands clear of it.
  list: { marginLeft: -EDGE },
  items: { paddingLeft: EDGE },
  item: { flexDirection: "row", alignItems: "center", paddingRight: RAIL_GAP },
  marker: { textAlign: "center" },
  pill: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    borderRadius: 14,
  },
  primary: { lineHeight: 20 },
  fade: { position: "absolute", left: -EDGE, top: 0, bottom: 0, width: EDGE },
});
