import React from "react";
import { StyleSheet, View } from "react-native";
import {
  ArrowUpRight,
  Bell,
  Buildings,
  ChatText,
  Devices,
  Info,
  Moon,
  Phone,
  Question,
  ShieldCheck,
} from "phosphor-react-native";
import { router, type Href } from "expo-router";
import Constants from "expo-constants";
import { getServerUrl, isHostedServer } from "@core/config/serverUrl";
import { useAuth } from "@core/providers/AuthContext";
import { SessionGroup } from "@features/auth/components/SessionGroup";
import { useMyOrganizations } from "@features/auth/useMyOrganizations";
import { useSignOut } from "@features/auth/useSignOut";
import { useSessions } from "@features/you/useSessions";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow, type ListRowProps } from "@shared/components/ListRow";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { useTheme } from "@shared/hooks/useTheme";
import {
  DOCS_URL,
  WEBSITE_URL,
  composeSupportEmail,
  openExternalLink,
} from "@shared/lib/externalLinks";
import { GUTTER, SPACE } from "@theme/tokens";

const AVATAR_SIZE = 72;

export function YouScreen() {
  const { user, organizationId } = useAuth();
  const { signOut, signingOut } = useSignOut();
  const { sessions } = useSessions();
  const { data: organizations } = useMyOrganizations();

  const name = user?.fullName || user?.username || "User";
  const organizationName = organizations?.find((org) => org.id === organizationId)?.name;
  const appVersion = Constants.expoConfig?.version;

  return (
    <Screen background="grouped" header={<ScreenHeader title="You" />}>
      <ScreenScroll>
        <View style={styles.profile}>
          <Avatar name={name} avatarUrl={user?.avatarUrl} size={AVATAR_SIZE} />
          <View style={styles.identity}>
            <AppText variant="title2" numberOfLines={2} style={styles.centered}>
              {name}
            </AppText>
            {user?.email ? (
              <AppText variant="callout" tone="secondary" numberOfLines={1} style={styles.centered}>
                {user.email}
              </AppText>
            ) : null}
          </View>
        </View>

        <ListGroup title="Account">
          <PageRow
            icon={Buildings}
            title="Organization"
            value={organizationName}
            href="/you/organization"
          />
          <PageRow
            icon={Devices}
            title="Sessions"
            value={sessions.length > 0 ? String(sessions.length) : undefined}
            href="/you/sessions"
          />
          <PageRow icon={ShieldCheck} title="Security" href="/you/security" />
          <PageRow icon={Bell} title="Notifications" href="/you/notifications" />
        </ListGroup>

        <ListGroup title="App">
          <PageRow icon={Moon} title="Appearance" href="/you/appearance" />
          <PageRow icon={Phone} title="Calls" href="/you/calls" />
        </ListGroup>

        <ListGroup title="About">
          <LinkRow
            icon={Question}
            title="Help and docs"
            onPress={() => openExternalLink(DOCS_URL)}
          />
          {isHostedServer(getServerUrl()) ? (
            <LinkRow
              icon={ChatText}
              title="Send feedback"
              onPress={() => composeSupportEmail("Uniffy mobile feedback")}
            />
          ) : null}
          <LinkRow
            icon={Info}
            title="About Uniffy"
            value={appVersion ? `v${appVersion}` : undefined}
            onPress={() => openExternalLink(WEBSITE_URL)}
          />
        </ListGroup>

        <SessionGroup onSignOut={() => void signOut()} signingOut={signingOut} />
      </ScreenScroll>
    </Screen>
  );
}

function PageRow({ href, ...row }: ListRowProps & { href: string }) {
  return <ListRow {...row} chevron onPress={() => router.push(href as Href)} />;
}

/** Leaves the app, which the arrow announces. */
function LinkRow(props: ListRowProps) {
  const T = useTheme();
  return (
    <ListRow
      {...props}
      accessibilityRole="link"
      trailing={<ArrowUpRight size={18} color={T.textFaint} />}
    />
  );
}

const styles = StyleSheet.create({
  profile: {
    alignItems: "center",
    gap: SPACE.md,
    paddingTop: SPACE.sm,
    paddingHorizontal: GUTTER,
  },
  identity: { alignItems: "center", gap: SPACE.xxs, alignSelf: "stretch" },
  centered: { textAlign: "center" },
});
