import { useCallback, useState } from "react";
import { BackHandler, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

/** Multi select in a list of files and folders. */
export function useFileSelection() {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const start = useCallback((id?: string) => {
    setSelecting(true);
    setSelected(new Set(id ? [id] : []));
  }, []);

  const stop = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** Selects all of them, or nothing when all are selected. */
  const toggleAll = useCallback((ids: string[]) => {
    setSelected((prev) => (ids.every((id) => prev.has(id)) ? new Set() : new Set(ids)));
  }, []);

  // Android back ends a selection before it leaves the screen.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS === "web" || !selecting) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        stop();
        return true;
      });
      return () => sub.remove();
    }, [selecting, stop]),
  );

  return { selecting, selected, start, stop, toggle, toggleAll };
}
