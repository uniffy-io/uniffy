import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Appearance, Platform, useColorScheme } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { settingsApi } from "@core/api/settingsApi";
import { loadDateTimePrefs, setDateTimePrefs } from "@core/datetimePrefs";
import { hslToHex } from "@theme/colorUtils";
import { accentTokens } from "@theme/contrast";
import { DARK, LIGHT, DEFAULT_ACCENT_HSL, ACCENT_PRESETS } from "@theme/theme";
import type { ThemeColors } from "@theme/theme";

export type ThemeMode = "system" | "light" | "dark";

/** How a mention that stands alone looks. */
export type MentionDisplay = "text" | "card";

type AppearanceChange = Parameters<typeof settingsApi.updateProfile>[0]["appearance"];

type ThemeContextValue = {
  colors: ThemeColors & { isDark: boolean };
  themeMode: ThemeMode;
  accentColorHsl: string | null;
  mentionDisplay: MentionDisplay;
  setThemeMode: (mode: ThemeMode) => void;
  setAccentColor: (hsl: string | null) => void;
  setMentionDisplay: (display: MentionDisplay) => void;
  /** Empty/null timezone = automatic (device zone). */
  setTimezonePref: (timeZone: string | null) => void;
  setWeekStartPref: (weekStart: "monday" | "saturday" | "sunday") => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

const THEME_MODE_KEY = "uniffy_theme_mode";
const ACCENT_COLOR_KEY = "uniffy_accent_color";
const MENTION_DISPLAY_KEY = "uniffy_mention_display";
const PROFILE_ID_KEY = "uniffy_settings_profile_id";

/** The names the settings of the account have for it. */
const ACCOUNT_DISPLAY = { text: "compact", card: "expanded" } as const;

async function storeItem(key: string, value: string): Promise<void> {
  await AsyncStorage.setItem(key, value);
}

async function loadItem(key: string): Promise<string | null> {
  return AsyncStorage.getItem(key);
}

async function removeItem(key: string): Promise<void> {
  await AsyncStorage.removeItem(key);
}

// Accents persist on the device and in the settings profile; values from
// retired preset palettes fall back to the brand default instead of pinning
// an off-brand color forever.
function isKnownAccent(hsl: string): boolean {
  return ACCENT_PRESETS.some((preset) => preset.hsl === hsl);
}

/**
 * A change shows on this phone at once. `onSaveFailed` tells when the account did not get it, since
 * the next start takes the settings of the account again.
 */
export function ThemeProvider({
  children,
  onSaveFailed,
}: {
  children: React.ReactNode;
  onSaveFailed: (error: unknown) => void;
}) {
  const systemColorScheme = useColorScheme();
  const { isAuthenticated } = useAuth();

  const [themeMode, setThemeModeState] = useState<ThemeMode>("system");
  const [accentColorHsl, setAccentColorHslState] = useState<string | null>(null);
  const [mentionDisplay, setMentionDisplayState] = useState<MentionDisplay>("card");
  const [profileId, setProfileId] = useState<string | null>(null);
  const [cacheLoaded, setCacheLoaded] = useState(false);
  // Chosen while the settings of the account were on their way, whose answer is older than these.
  const chosenMeanwhile = useRef(new Set<keyof NonNullable<AppearanceChange>>());
  const saves = useRef(0);

  // Load cached preferences on mount
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [cachedMode, cachedAccent, cachedDisplay, cachedProfileId] = await Promise.all([
        loadItem(THEME_MODE_KEY),
        loadItem(ACCENT_COLOR_KEY),
        loadItem(MENTION_DISPLAY_KEY),
        loadItem(PROFILE_ID_KEY),
        loadDateTimePrefs(),
      ]);
      if (!mounted) return;
      if (cachedMode === "light" || cachedMode === "dark" || cachedMode === "system") {
        setThemeModeState(cachedMode);
      }
      if (cachedAccent && isKnownAccent(cachedAccent)) {
        setAccentColorHslState(cachedAccent);
      }
      if (cachedDisplay === "text" || cachedDisplay === "card") {
        setMentionDisplayState(cachedDisplay);
      }
      if (cachedProfileId) {
        setProfileId(cachedProfileId);
      }
      setCacheLoaded(true);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // The keyboard, alerts, native headers and glass read the native color scheme.
  useEffect(() => {
    if (Platform.OS === "web") return;
    Appearance.setColorScheme(themeMode === "system" ? "unspecified" : themeMode);
  }, [themeMode]);

  // The account can change on another device, so its settings are read again when the app or the
  // network comes back.
  useEffect(() => {
    if (!isAuthenticated || !cacheLoaded) return;
    let latest = 0;
    const chosen = chosenMeanwhile.current;

    const load = async () => {
      if (saves.current > 0) return;
      const asked = ++latest;
      chosen.clear();
      try {
        const response = await settingsApi.getEffectiveSettings();
        if (asked !== latest) return;

        const appearance = response.effectiveSettings?.appearance;
        const profile = response.profile;

        if (profile?.id) {
          setProfileId(profile.id);
          await storeItem(PROFILE_ID_KEY, profile.id);
        }

        if (appearance?.theme && !chosen.has("theme")) {
          const mode = appearance.theme as ThemeMode;
          if (mode === "system" || mode === "light" || mode === "dark") {
            setThemeModeState(mode);
            await storeItem(THEME_MODE_KEY, mode);
          }
        }

        if (
          appearance?.accentColor &&
          isKnownAccent(appearance.accentColor) &&
          !chosen.has("accentColor")
        ) {
          setAccentColorHslState(appearance.accentColor);
          await storeItem(ACCENT_COLOR_KEY, appearance.accentColor);
        }

        if (appearance?.mentionDisplay && !chosen.has("mentionDisplay")) {
          const display =
            appearance.mentionDisplay === ACCOUNT_DISPLAY.text ? ("text" as const) : "card";
          setMentionDisplayState(display);
          await storeItem(MENTION_DISPLAY_KEY, display);
        }

        // The calendar renders in the member's chosen zone and week start, so
        // these travel with the same settings fetch as the theme.
        setDateTimePrefs({
          ...(chosen.has("timezone") ? null : { timezone: appearance?.timezone ?? null }),
          ...(chosen.has("weekStart") ? null : { weekStart: appearance?.weekStart ?? null }),
        });
      } catch {
        // The cached values stay.
      }
    };

    void load();
    const stops = [focusManager, onlineManager].map((manager) =>
      manager.subscribe((back: boolean) => {
        if (back) void load();
      }),
    );
    return () => {
      latest = -1;
      for (const stop of stops) stop();
    };
  }, [isAuthenticated, cacheLoaded]);

  const saveAppearance = useCallback(
    async (appearance: AppearanceChange) => {
      if (!isAuthenticated) return;
      saves.current += 1;
      try {
        // Missing as long as the settings could not be loaded, for example after a start offline.
        const id = profileId ?? (await settingsApi.getEffectiveSettings()).profile?.id;
        if (!id) throw new Error("The account has no settings profile");
        setProfileId(id);
        await settingsApi.updateProfile({ profileId: id, appearance });
      } catch (error) {
        onSaveFailed(error);
      } finally {
        saves.current -= 1;
      }
    },
    [isAuthenticated, profileId, onSaveFailed],
  );

  const setThemeMode = useCallback(
    (mode: ThemeMode) => {
      chosenMeanwhile.current.add("theme");
      setThemeModeState(mode);
      storeItem(THEME_MODE_KEY, mode).catch(() => {});
      void saveAppearance({ theme: mode });
    },
    [saveAppearance],
  );

  const setAccentColor = useCallback(
    (hsl: string | null) => {
      chosenMeanwhile.current.add("accentColor");
      setAccentColorHslState(hsl);
      if (hsl) {
        storeItem(ACCENT_COLOR_KEY, hsl).catch(() => {});
      } else {
        removeItem(ACCENT_COLOR_KEY).catch(() => {});
      }
      void saveAppearance({ accentColor: hsl ?? DEFAULT_ACCENT_HSL });
    },
    [saveAppearance],
  );

  const setMentionDisplay = useCallback(
    (display: MentionDisplay) => {
      chosenMeanwhile.current.add("mentionDisplay");
      setMentionDisplayState(display);
      storeItem(MENTION_DISPLAY_KEY, display).catch(() => {});
      void saveAppearance({ mentionDisplay: ACCOUNT_DISPLAY[display] });
    },
    [saveAppearance],
  );

  const setTimezonePref = useCallback(
    (timeZone: string | null) => {
      chosenMeanwhile.current.add("timezone");
      setDateTimePrefs({ timezone: timeZone });
      void saveAppearance({ timezone: timeZone ?? "" });
    },
    [saveAppearance],
  );

  const setWeekStartPref = useCallback(
    (weekStart: "monday" | "saturday" | "sunday") => {
      chosenMeanwhile.current.add("weekStart");
      setDateTimePrefs({ weekStart });
      void saveAppearance({ weekStart });
    },
    [saveAppearance],
  );

  const value = useMemo(() => {
    const resolvedIsDark =
      themeMode === "system" ? systemColorScheme === "dark" : themeMode === "dark";

    const base = resolvedIsDark ? DARK : LIGHT;
    const accent = accentColorHsl
      ? accentTokens(hslToHex(accentColorHsl), base, resolvedIsDark)
      : null;

    const colors: ThemeColors & { isDark: boolean } = {
      ...base,
      ...accent,
      isDark: resolvedIsDark,
    };

    return {
      colors,
      themeMode,
      accentColorHsl,
      mentionDisplay,
      setThemeMode,
      setAccentColor,
      setMentionDisplay,
      setTimezonePref,
      setWeekStartPref,
    };
  }, [
    themeMode,
    accentColorHsl,
    mentionDisplay,
    systemColorScheme,
    setThemeMode,
    setAccentColor,
    setMentionDisplay,
    setTimezonePref,
    setWeekStartPref,
  ]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** The dark theme in the brand accent, for a part of the app that is dark in both modes. */
export function DarkThemeProvider({ children }: { children: React.ReactNode }) {
  const context = useThemeContext();
  const value = useMemo(() => ({ ...context, colors: { ...DARK, isDark: true } }), [context]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useThemeContext() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useThemeContext must be used within ThemeProvider");
  }
  return ctx;
}
