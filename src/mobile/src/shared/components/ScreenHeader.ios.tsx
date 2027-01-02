import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import { Stack, useNavigation } from "expo-router";
import type { NativeStackNavigationOptions, NativeStackNavigationProp } from "expo-router";
import type { ParamListBase } from "expo-router/react-navigation";
import type { SFSymbol } from "expo-symbols";
import { MagnifyingGlass } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import type {
  HeaderAction,
  HeaderIcon,
  HeaderMenuItem,
  HeaderMenuSection,
  HeaderSearch,
  ScreenHeaderProps,
} from "@shared/components/screenHeaderTypes";
import { useScreenState } from "@shared/components/screenState";
import { Touch } from "@shared/components/Touch";
import { useFieldText } from "@shared/hooks/useFieldText";
import { useTheme } from "@shared/hooks/useTheme";
import { liquidGlass } from "@shared/lib/liquidGlass";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";
import { headerOptions } from "@shared/navigation/screenOptions";
import { CHROME_MAX_FONT_SCALE, FONT, TYPE } from "@theme/typography";

const BAR_MARGIN = 16;
const BAR_BUTTON = 44;
const BAR_GAP = 8;

type MenuItemContent = Omit<HeaderMenuItem, "onPress" | "icon"> & { sf?: SFSymbol };
type MenuContent = { title?: string; items: MenuItemContent[] }[];
type ActionContent = Omit<HeaderAction, "onPress" | "icon" | "menu"> & {
  sf: SFSymbol;
  menu?: MenuContent;
};
type ToolbarContent = {
  hasBack: boolean;
  hasIdentity: boolean;
  hasLeading: boolean;
  /** Label of the button that opens the field. */
  search?: string;
  /** `alone` while a field opened on demand has the whole bar. */
  field?: "alone" | "beside";
  actions: ActionContent[];
  menu?: MenuContent;
  primary?: { label: string; disabled?: boolean; busy?: boolean };
};

/**
 * Header of a screen, handed to the native navigation bar. The search field is our own, since the
 * one of the system stands in the way of sheets and does not report its close button on iOS 27:
 * https://github.com/software-mansion/react-native-screens/issues/5075
 */
export function ScreenHeader(props: ScreenHeaderProps) {
  const T = useTheme();
  const { width } = useWindowDimensions();
  const screen = useScreenState();
  const titlePassed = useStoreValue(screen.titlePassed);
  const {
    title,
    subtitle,
    variant = "detail",
    compact,
    titleOnScroll,
    onBack,
    identity,
    search,
  } = props;
  const [searchOpen, setSearchOpen] = useState(!!search?.value);
  const searchMode = search?.mode;
  const field = searchMode === "field" ? "beside" : searchMode && searchOpen ? "alone" : undefined;
  const alone = field === "alone";
  const isRoot = variant === "root";
  const largeTitle = isRoot && !compact && !!title;

  const [content] = useState(() => createValueStore(props));
  useLayoutEffect(() => {
    content.set(props);
  });

  const toolbar = useStableContent<ToolbarContent>({
    // Going back in the stack is the job of the button of the system.
    hasBack: !alone && !!onBack,
    hasIdentity: !alone && !!identity,
    hasLeading: !alone && !!props.leading,
    search: searchMode === "button" && !alone ? search?.placeholder : undefined,
    field,
    actions: alone ? [] : (props.actions ?? []).map(actionContent),
    menu: alone ? undefined : menuContent(props.menu),
    primary:
      props.primary && !alone
        ? {
            label: props.primary.label,
            disabled: props.primary.disabled,
            busy: props.primary.busy,
          }
        : undefined,
  });

  const rightCount =
    toolbar.actions.length +
    (toolbar.menu ? 1 : 0) +
    (toolbar.primary ? 2 : 0) +
    (toolbar.search || alone ? 1 : 0);
  const rightWidth = rightCount ? BAR_BUTTON * rightCount + BAR_GAP : 0;
  const leftWidth = isRoot || alone ? 0 : BAR_BUTTON + BAR_GAP;

  const press = useCallback(
    (find: (current: ScreenHeaderProps) => { onPress?: () => void } | undefined) => () =>
      find(content.get())?.onPress?.(),
    [content],
  );

  const right = useMemo(
    () =>
      [
        toolbar.search ? (
          <Stack.Toolbar.Button
            key="search"
            icon={HEADER_ICONS.search.sf}
            accessibilityLabel={toolbar.search}
            onPress={() => setSearchOpen(true)}
          />
        ) : null,
        toolbar.field === "alone" ? (
          <Stack.Toolbar.Button
            key="close"
            icon={HEADER_ICONS.close.sf}
            accessibilityLabel="Close search"
            onPress={() => {
              setSearchOpen(false);
              content.get().search?.onChangeText("");
            }}
          />
        ) : null,
        ...toolbar.actions.map((action) => {
          const find = (current: ScreenHeaderProps) =>
            current.actions?.find((candidate) => candidate.key === action.key);
          const look = {
            icon: action.sf,
            accessibilityLabel: action.badge ? `${action.label}, ${action.badge}` : action.label,
            disabled: action.disabled,
            tintColor: action.active
              ? T.accentText
              : action.tone === "success"
                ? T.green
                : action.tone === "danger"
                  ? T.red
                  : undefined,
          };
          const badge = action.badge ? (
            <Stack.Toolbar.Badge
              style={
                action.badgeTone === "neutral"
                  ? { backgroundColor: T.surfaceHigh, color: T.text }
                  : { backgroundColor: T.badge }
              }
            >
              {action.badge > 99 ? "99+" : String(action.badge)}
            </Stack.Toolbar.Badge>
          ) : null;
          return action.menu ? (
            <Stack.Toolbar.Menu key={action.key} {...look}>
              {badge}
              {menuElements(action.menu, (itemKey) =>
                press((current) => findItem(find(current)?.menu, itemKey)),
              )}
            </Stack.Toolbar.Menu>
          ) : (
            <Stack.Toolbar.Button key={action.key} {...look} onPress={press(find)}>
              {badge}
            </Stack.Toolbar.Button>
          );
        }),
        toolbar.primary?.busy ? (
          <Stack.Toolbar.View key="primary">
            <View style={styles.busy} accessibilityLabel={toolbar.primary.label}>
              <ActivityIndicator size="small" color={T.accentText} />
            </View>
          </Stack.Toolbar.View>
        ) : toolbar.primary ? (
          <Stack.Toolbar.Button
            key="primary"
            variant="prominent"
            tintColor={T.accent}
            // The label keeps this color while disabled, so it has to say that itself. Before iOS 26
            // the button has no fill.
            style={{
              fontWeight: FONT.semibold,
              color: toolbar.primary.disabled
                ? T.textFaint
                : liquidGlass
                  ? T.onAccent
                  : T.accentText,
            }}
            disabled={toolbar.primary.disabled}
            onPress={press((current) => current.primary)}
          >
            {toolbar.primary.label}
          </Stack.Toolbar.Button>
        ) : null,
        toolbar.menu ? (
          <Stack.Toolbar.Menu
            key="menu"
            icon={HEADER_ICONS.more.sf}
            accessibilityLabel="More options"
          >
            {menuElements(toolbar.menu, (itemKey) =>
              press((current) => findItem(current.menu, itemKey)),
            )}
          </Stack.Toolbar.Menu>
        ) : null,
      ].filter((item) => item !== null),
    [T, content, press, toolbar],
  );

  const searchField = useRef<TextInput>(null);
  const roomBetween = width - BAR_MARGIN * 2 - leftWidth - BAR_GAP - rightWidth;
  const left = useMemo(
    () =>
      [
        toolbar.hasBack ? (
          <Stack.Toolbar.Button
            key="back"
            icon={HEADER_ICONS.back.sf}
            accessibilityLabel="Back"
            onPress={() => content.get().onBack?.()}
          />
        ) : null,
        toolbar.hasLeading ? (
          <Stack.Toolbar.View key="leading" hidesSharedBackground>
            <BarLeading content={content} />
          </Stack.Toolbar.View>
        ) : null,
        toolbar.hasIdentity ? (
          <Stack.Toolbar.View key="identity">
            <BarIdentity content={content} width={roomBetween} />
          </Stack.Toolbar.View>
        ) : null,
        toolbar.field ? (
          <Stack.Toolbar.View key="field">
            <BarSearch content={content} width={roomBetween} field={searchField} />
          </Stack.Toolbar.View>
        ) : null,
      ].filter((item) => item !== null),
    [content, roomBetween, toolbar],
  );

  // A field that is always there takes the focus once its screen has come in, or the bar would be
  // built again under the keyboard. On the way back from a result it stays without focus, so the
  // keyboard does not cover the list.
  const focusOnArrival = searchMode === "field" && !!search?.autoFocus;
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const hasArrived = useRef(false);
  useEffect(() => {
    if (!focusOnArrival) return;
    return navigation.addListener("transitionEnd", ({ data }) => {
      if (data.closing || hasArrived.current) return;
      hasArrived.current = true;
      searchField.current?.focus();
    });
  }, [navigation, focusOnArrival]);

  const fillsBar = !!identity || !!field;
  const hidesBack = !!onBack || alone;
  const titleVisible = !fillsBar && (!titleOnScroll || titlePassed);
  const titleWidth = width - 2 * (BAR_MARGIN + Math.max(leftWidth, rightWidth));
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...headerOptions({ isDark: T.isDark, variant: largeTitle ? "root" : "detail" }),
      title,
      headerTitle: !titleVisible
        ? NoTitle
        : subtitle
          ? () => <BarTitle title={title} subtitle={subtitle} maxWidth={titleWidth} />
          : title,
      headerBackVisible: hidesBack ? false : fillsBar ? true : undefined,
    }),
    [T.isDark, fillsBar, hidesBack, largeTitle, subtitle, title, titleVisible, titleWidth],
  );

  return (
    <>
      <Stack.Screen options={options} />
      {left.length > 0 ? <Stack.Toolbar placement="left">{left}</Stack.Toolbar> : null}
      {right.length > 0 ? <Stack.Toolbar placement="right">{right}</Stack.Toolbar> : null}
    </>
  );
}

/**
 * The same object as long as the content is equal. The router registers header items by identity,
 * and a new object on every render would build the native buttons again and close an open menu.
 */
function useStableContent<T>(content: T): T {
  const key = JSON.stringify(content);
  return useMemo(() => JSON.parse(key) as T, [key]);
}

function actionContent({ icon, onPress: _onPress, menu, ...action }: HeaderAction): ActionContent {
  return { ...action, sf: symbolOf(icon, action), menu: menuContent(menu) };
}

function symbolOf(
  icon: HeaderIcon,
  { active, badge, tone }: Pick<HeaderAction, "active" | "badge" | "tone">,
) {
  if ((active || tone === "success") && icon.sfActive) return icon.sfActive;
  if (badge && icon.sfBadge && !liquidGlass) return icon.sfBadge;
  return icon.sf;
}

function menuContent(sections?: HeaderMenuSection[]): MenuContent | undefined {
  const filled = sections?.filter((section) => section.items.length > 0);
  if (!filled?.length) return undefined;
  return filled.map(({ title, items }) => ({
    title,
    items: items.map(({ icon, onPress: _onPress, ...item }) => ({ ...item, sf: icon?.sf })),
  }));
}

function findItem(sections: HeaderMenuSection[] | undefined, key: string) {
  return sections?.flatMap((section) => section.items).find((item) => item.key === key);
}

function menuElements(sections: MenuContent, onPress: (key: string) => () => void) {
  return sections.map((section, index) => (
    // An inline submenu is what UIKit draws as a section.
    <Stack.Toolbar.Menu key={section.title ?? index} inline title={section.title}>
      {section.items.map((item) => (
        <Stack.Toolbar.MenuAction
          key={item.key}
          icon={item.sf}
          subtitle={item.subtitle}
          isOn={item.selected}
          destructive={item.destructive}
          disabled={item.disabled}
          onPress={onPress(item.key)}
        >
          {item.label}
        </Stack.Toolbar.MenuAction>
      ))}
    </Stack.Toolbar.Menu>
  ));
}

/** Takes the place of the title in the bar. The back menu of the system still lists the screen. */
function NoTitle() {
  return <View />;
}

function BarTitle({
  title,
  subtitle,
  maxWidth,
}: {
  title: string;
  subtitle: string;
  maxWidth: number;
}) {
  return (
    <View style={[styles.title, { maxWidth }]} accessibilityRole="header">
      <AppText variant="headline" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
        {title}
      </AppText>
      <AppText
        variant="caption"
        tone="secondary"
        weight="regular"
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
      >
        {subtitle}
      </AppText>
    </View>
  );
}

function BarLeading({ content }: { content: ValueStore<ScreenHeaderProps> }) {
  const { leading } = useStoreValue(content);
  if (!leading) return null;
  return (
    <Touch
      onPress={leading.onPress}
      accessibilityRole="button"
      accessibilityLabel={leading.label}
      style={styles.leading}
    >
      {leading.element}
    </Touch>
  );
}

function BarIdentity({
  content,
  width,
}: {
  content: ValueStore<ScreenHeaderProps>;
  width: number;
}) {
  const { title, subtitle, identity } = useStoreValue(content);
  if (!identity) return null;
  return (
    <Touch
      onPress={identity.onPress}
      disabled={!identity.onPress}
      accessibilityRole={identity.onPress ? "button" : "header"}
      accessibilityLabel={identity.accessibilityLabel}
      style={[styles.identity, { width }]}
    >
      {identity.avatar}
      <View style={styles.identityText}>
        <AppText
          variant="headline"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={styles.identityName}
        >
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

type BarSearchProps = {
  content: ValueStore<ScreenHeaderProps>;
  width: number;
  field: React.RefObject<TextInput | null>;
};

function BarSearch({ content, ...rest }: BarSearchProps) {
  const { search } = useStoreValue(content);
  return search ? <SearchInput search={search} {...rest} /> : null;
}

function SearchInput({
  search,
  width,
  field,
}: Omit<BarSearchProps, "content"> & { search: HeaderSearch }) {
  const T = useTheme();
  const text = useFieldText(search.value, search.onChangeText);
  return (
    // The bar puts glass behind it. Before iOS 26 it has none.
    <View style={[styles.search, { width }, !liquidGlass && { backgroundColor: T.surfaceHover }]}>
      <MagnifyingGlass size={20} color={T.textDim} />
      <TextInput
        {...text}
        ref={field}
        placeholder={search.placeholder}
        placeholderTextColor={T.textFaint}
        selectionColor={T.accent}
        accessibilityLabel={search.placeholder}
        // One that was opened to type. With a text in it, it came back with its page.
        autoFocus={search.mode === "button" && !search.value}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="always"
        returnKeyType="search"
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        testID="header-search-input"
        style={[styles.searchInput, { color: T.text }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  title: { alignItems: "center" },
  busy: { width: BAR_BUTTON, height: BAR_BUTTON, alignItems: "center", justifyContent: "center" },
  // The bar starts at the margin of the page, and so does the avatar in this wider target.
  leading: { width: BAR_BUTTON, height: BAR_BUTTON, justifyContent: "center" },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: BAR_BUTTON,
    paddingLeft: 4,
    paddingRight: 12,
  },
  identityText: { flex: 1, minWidth: 0 },
  identityName: { lineHeight: 21 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: BAR_BUTTON,
    paddingHorizontal: 12,
    borderRadius: BAR_BUTTON / 2,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: BAR_BUTTON,
    padding: 0,
    fontSize: TYPE.body.fontSize,
  },
});
