import React, { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, StyleSheet, TextInput, View } from "react-native";
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";
import type { IconButtonProps } from "@shared/components/IconButton";
import type {
  HeaderAction,
  HeaderMenuSection,
  HeaderSearch,
  ScreenHeaderProps,
} from "@shared/components/screenHeaderTypes";
import type { ScreenBackground } from "@shared/components/screenState";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import type { SurfaceLevel } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { usePopoverMenu } from "@shared/components/usePopoverMenu";
import { useFieldText } from "@shared/hooks/useFieldText";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS } from "@theme/platform";
import { GUTTER, RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE, TYPE } from "@theme/typography";

const HEIGHT = isIOS ? 52 : 64;
const SEARCH_HEIGHT = 56;
const COLOR_MS = 160;

type TopAppBarProps = Omit<ScreenHeaderProps, "compact" | "titleOnScroll" | "onBack"> & {
  navigation?: { kind: "back" | "close"; onPress: () => void };
  titleVisible?: boolean;
  scrolled?: boolean;
  background?: ScreenBackground;
  /** Free content at the end, in place of `actions`. */
  accessory?: React.ReactNode;
};

/**
 * Material app bar. The navigator draws it on Android through `ScreenHeader`, and an overlay
 * without a navigator, such as a call, draws it itself on both platforms.
 */
export function TopAppBar({
  title,
  subtitle,
  variant = "detail",
  identity,
  leading,
  actions = [],
  menu,
  primary,
  search,
  navigation,
  titleVisible = true,
  scrolled = false,
  background = "plain",
  accessory,
}: TopAppBarProps) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const [searchOpen, setSearchOpen] = useState(!!search?.value);
  const searching = !!search && (search.mode === "field" || searchOpen);

  const rest = background === "grouped" ? T.groupedBg : T.pageBg;
  // The grouped page of the light theme already has the color of a surface.
  const raised = rest === T.surface ? T.surfaceHover : T.surface;
  // What sits on the bar has to stay visible in both of its colors.
  const level: SurfaceLevel = !scrolled
    ? background === "grouped"
      ? "grouped"
      : "page"
    : raised === T.surface
      ? "card"
      : "raised";
  const progress = useSharedValue(scrolled ? 1 : 0);
  useEffect(() => {
    progress.set(withTiming(scrolled ? 1 : 0, { duration: COLOR_MS }));
  }, [progress, scrolled]);
  const barStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.get(), [0, 1], [rest, raised]),
  }));

  const closeSearch = () => {
    search?.onChangeText("");
    setSearchOpen(false);
  };

  const buttons = (
    <>
      {search?.mode === "button" ? (
        <IconButton
          icon={HEADER_ICONS.search.Icon}
          label={search.placeholder}
          onPress={() => setSearchOpen(true)}
          testID="header-search"
        />
      ) : null}
      {actions.map((action) => (
        <BarAction key={action.key} action={action} />
      ))}
    </>
  );
  // A field opened on demand takes the whole bar.
  const showsMenu = !(searching && search.mode === "button");
  const overflow =
    showsMenu && menu?.some((section) => section.items.length > 0) ? (
      <MenuButton
        icon={HEADER_ICONS.more.Icon}
        label="More options"
        sections={menu}
        testID="header-menu"
      />
    ) : null;

  return (
    <SurfaceLevelContext.Provider value={level}>
      <Animated.View style={[{ paddingTop: insets.top }, barStyle]}>
        <View style={styles.bar}>
          {searching ? (
            <>
              <BarSearch
                search={search}
                fill={scrolled ? T.surfaceHover : raised}
                onBack={search.mode === "button" ? closeSearch : navigation?.onPress}
                // With a text in it the field came back with its page, and nobody asked to type.
                autoFocus={search.mode === "button" ? !search.value : search.autoFocus}
              />
              {search.mode === "field" ? buttons : null}
            </>
          ) : (
            <>
              {navigation ? (
                <IconButton
                  icon={navigation.kind === "close" ? X : HEADER_ICONS.back.Icon}
                  label={navigation.kind === "close" ? "Close" : "Back"}
                  onPress={navigation.onPress}
                  testID="header-back"
                />
              ) : null}
              {leading ? (
                <Touch
                  borderless
                  onPress={leading.onPress}
                  accessibilityRole="button"
                  accessibilityLabel={leading.label}
                  style={styles.leading}
                >
                  {leading.element}
                </Touch>
              ) : null}
              {identity ? (
                <Identity title={title} subtitle={subtitle} identity={identity} />
              ) : (
                <BarTitle
                  title={title}
                  subtitle={subtitle}
                  large={variant === "root"}
                  visible={titleVisible}
                  atEdge={!navigation && !leading}
                />
              )}
              {buttons}
              {accessory}
            </>
          )}
          {primary ? (
            <Button
              label={primary.label}
              onPress={primary.onPress}
              disabled={primary.disabled}
              busy={primary.busy}
              size="small"
              style={styles.primary}
              testID="header-primary"
            />
          ) : null}
          {overflow}
        </View>
      </Animated.View>
    </SurfaceLevelContext.Provider>
  );
}

function BarTitle({
  title,
  subtitle,
  large,
  visible,
  atEdge,
}: {
  title: string;
  subtitle?: string;
  large: boolean;
  visible: boolean;
  atEdge: boolean;
}) {
  const shown = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    shown.set(withTiming(visible ? 1 : 0, { duration: COLOR_MS }));
  }, [shown, visible]);
  const style = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return (
    <Animated.View
      style={[styles.title, atEdge && styles.titleAtEdge, style]}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
    >
      <AppText
        variant={large ? "title1" : "title3"}
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        accessibilityRole="header"
      >
        {title}
      </AppText>
      {subtitle ? (
        <AppText
          variant="footnote"
          tone="secondary"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        >
          {subtitle}
        </AppText>
      ) : null}
    </Animated.View>
  );
}

function Identity({
  title,
  subtitle,
  identity,
}: Pick<TopAppBarProps, "title" | "subtitle"> & {
  identity: NonNullable<TopAppBarProps["identity"]>;
}) {
  return (
    <Touch
      feedback="highlight"
      onPress={identity.onPress}
      disabled={!identity.onPress}
      accessibilityRole={identity.onPress ? "button" : "header"}
      accessibilityLabel={identity.accessibilityLabel}
      style={styles.identity}
    >
      {identity.avatar}
      <View style={styles.identityText}>
        <AppText variant="headline" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
          {title}
        </AppText>
        {subtitle ? (
          <AppText
            variant="caption"
            tone="secondary"
            weight="regular"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          >
            {subtitle}
          </AppText>
        ) : null}
      </View>
    </Touch>
  );
}

function BarAction({ action }: { action: HeaderAction }) {
  const shared = {
    icon: action.icon.Icon,
    label: action.label,
    badge: action.badge,
    badgeTone: action.badgeTone,
    active: action.active,
    disabled: action.disabled,
    tone: !action.tone || action.tone === "default" ? "primary" : action.tone,
    testID: `header-${action.key}`,
  } as const;
  if (action.menu) return <MenuButton {...shared} sections={action.menu} />;
  return <IconButton {...shared} onPress={action.onPress} />;
}

function MenuButton({
  sections,
  ...button
}: Omit<IconButtonProps, "onPress" | "ref"> & { sections: HeaderMenuSection[] }) {
  const { anchorRef, open, isOpen, menu } = usePopoverMenu(sections);
  return (
    <>
      <IconButton
        {...button}
        ref={anchorRef}
        onPress={open}
        accessibilityState={{ expanded: isOpen }}
      />
      {menu}
    </>
  );
}

function BarSearch({
  search,
  fill,
  onBack,
  autoFocus,
}: {
  search: HeaderSearch;
  fill: string;
  onBack?: () => void;
  autoFocus?: boolean;
}) {
  const T = useTheme();
  const text = useFieldText(search.value, search.onChangeText);
  const onDemand = search.mode === "button";
  const back = useRef(onBack);
  useEffect(() => {
    back.current = onBack;
  });

  // Back closes a field that covers the title before it leaves the screen. Under another screen, or
  // in a tab that is not open, the field has no say in it.
  useFocusEffect(
    useCallback(() => {
      if (!onDemand) return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        back.current?.();
        return true;
      });
      return () => subscription.remove();
    }, [onDemand]),
  );

  return (
    <View style={[styles.search, { backgroundColor: fill }]}>
      {onBack ? (
        <IconButton
          icon={HEADER_ICONS.back.Icon}
          label={onDemand ? "Close search" : "Back"}
          onPress={onBack}
          testID="header-back"
        />
      ) : (
        <View style={styles.searchLead} />
      )}
      <TextInput
        {...text}
        placeholder={search.placeholder}
        placeholderTextColor={T.textFaint}
        selectionColor={T.accent}
        cursorColor={T.accentText}
        accessibilityLabel={search.placeholder}
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        testID="header-search-input"
        style={[styles.searchInput, { color: T.text }]}
      />
      {text.value ? (
        <IconButton
          icon={X}
          iconSize={20}
          tone="secondary"
          label="Clear search"
          onPress={() => text.onChangeText("")}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: HEIGHT,
    paddingHorizontal: SPACE.xs,
  },
  // The bar has its own small margin, and an avatar stands on the margin of the page.
  leading: {
    minWidth: TOUCH.android,
    height: TOUCH.android,
    justifyContent: "center",
    paddingLeft: GUTTER - SPACE.xs,
  },
  title: { flex: 1, minWidth: 0, paddingLeft: SPACE.xs, paddingRight: SPACE.sm },
  titleAtEdge: { paddingLeft: SPACE.md },
  identity: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    gap: 10,
    paddingHorizontal: SPACE.xs,
  },
  identityText: { flex: 1, minWidth: 0 },
  primary: { minHeight: 40, paddingHorizontal: SPACE.lg + 2, marginRight: SPACE.md },
  search: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    height: SEARCH_HEIGHT,
    marginHorizontal: SPACE.xs,
    paddingHorizontal: SPACE.xs,
    borderRadius: RADIUS.chip,
  },
  searchLead: { width: SPACE.md },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: SEARCH_HEIGHT,
    padding: 0,
    paddingHorizontal: SPACE.xs,
    fontSize: TYPE.body.fontSize,
  },
});
