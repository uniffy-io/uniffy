import React, { useState } from "react";
import { StyleSheet } from "react-native";
import { getDeviceTimeZone } from "@core/datetimePrefs";
import { findTimeZones, timeZoneLabel } from "@features/you/timeZones";
import { BottomSheet } from "@shared/components/BottomSheet";
import { NoMatches } from "@shared/components/NoMatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";

/** Picks the zone times are shown in. No zone means the one of the phone. */
export function TimeZoneSheet({
  visible,
  zone,
  onSelect,
  onClose,
}: {
  visible: boolean;
  zone: string | null;
  onSelect: (zone: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const zones = findTimeZones(query, zone);
  const searching = query.trim().length > 0;

  const close = () => {
    setQuery("");
    onClose();
  };
  const pick = (next: string | null) => {
    onSelect(next);
    close();
  };

  return (
    <BottomSheet visible={visible} onClose={close} style={styles.sheet}>
      <SheetHeader title="Time zone" />
      <SheetSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder="Search cities"
        autoCapitalize="none"
      />
      <SheetScroll>
        {searching ? null : (
          <SheetRow
            title="Automatic"
            subtitle={timeZoneLabel(getDeviceTimeZone())}
            selected={!zone}
            onPress={() => pick(null)}
          />
        )}
        {zones.map((item) => (
          <SheetRow
            key={item}
            title={timeZoneLabel(item)}
            selected={item === zone}
            onPress={() => pick(item)}
          />
        ))}
        {zones.length === 0 ? <NoMatches text="Try the name of a larger city nearby." /> : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({ sheet: { height: "80%" } });
