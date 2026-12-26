import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  ScrollView,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Platform,
  ActivityIndicator,
  Keyboard,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@core/providers/AuthContext";
import { DeletionBlockers } from "@features/you/components/DeletionBlockers";
import { DeletionConsequences } from "@features/you/components/DeletionConsequences";
import {
  DELETION_UNSUPPORTED_MESSAGE,
  EMPTY_DELETION_FORM,
  canSubmitDeletion,
  deletionBlockers,
  deletionUnsupported,
  emailDiverges,
  erasureSummary,
  type DeletionForm,
} from "@features/you/accountDeletionForm";
import { SAVE_FIRST_NOTE, authoredContentChoice } from "@features/you/accountDeletionReview";
import { useAccountDeletionPreview, useDeleteAccount } from "@features/you/useAccountDeletion";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { DomainHeader } from "@shared/components/DomainHeader";
import { ScreenError } from "@shared/components/ScreenError";
import { ToggleRow } from "@shared/components/ToggleRow";
import { useTheme } from "@shared/hooks/useTheme";
import { BOTTOM_NAV_HEIGHT } from "@theme/theme";
import { FONT } from "@theme/typography";

const TITLE = "Delete account";
const ICON = "user";

export function DeleteAccountScreen() {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const bottomPad =
    Platform.OS === "web" ? BOTTOM_NAV_HEIGHT + 34 : BOTTOM_NAV_HEIGHT + insets.bottom;
  const { user } = useAuth();
  const previewQuery = useAccountDeletionPreview();
  const { submit, submitting, error, clearError } = useDeleteAccount();
  const [form, setForm] = useState<DeletionForm>(EMPTY_DELETION_FORM);
  const scrollView = useRef<ScrollView>(null);
  const confirmFocused = useRef(false);

  // The confirmation fields sit at the end of the page. Once the keyboard has taken its space,
  // the field being typed in and the button below it are brought back into view.
  useEffect(() => {
    const subscription = Keyboard.addListener("keyboardDidShow", () => {
      if (confirmFocused.current) scrollView.current?.scrollToEnd({ animated: true });
    });
    return () => subscription.remove();
  }, []);

  const preview = previewQuery.data;
  const accountEmail = user?.email ?? "";

  if (previewQuery.isError && !preview) {
    const unsupported = deletionUnsupported(previewQuery.error);
    return (
      <ScreenError
        title={TITLE}
        icon={ICON}
        color={T.accent}
        message={
          unsupported
            ? DELETION_UNSUPPORTED_MESSAGE
            : "What deleting your account would do could not be loaded."
        }
        onRetry={unsupported ? undefined : () => void previewQuery.refetch()}
      />
    );
  }

  if (!preview) {
    return (
      <View style={[styles.container, { backgroundColor: T.pageBg }]}>
        <DomainHeader title={TITLE} color={T.accent} icon={ICON} />
        <View style={styles.center}>
          <ActivityIndicator size="large" color={T.accent} />
        </View>
      </View>
    );
  }

  const blocked = deletionBlockers(preview);
  const authoredContent = authoredContentChoice(preview);
  const canSubmit = canSubmitDeletion({ preview, accountEmail, form }) && !submitting;
  const update = (patch: Partial<DeletionForm>) => {
    clearError();
    setForm((current) => ({ ...current, ...patch }));
  };
  const focusProps = {
    onFocus: () => {
      confirmFocused.current = true;
    },
    onBlur: () => {
      confirmFocused.current = false;
    },
  };
  const inputStyle = [
    styles.input,
    { color: T.textBright, backgroundColor: T.surface, borderColor: T.border },
  ];
  const usingRecoveryCode = form.secondFactorMethod === "recovery_code";
  const emailMismatch = emailDiverges(form.confirmEmail, accountEmail);

  return (
    <View style={[styles.container, { backgroundColor: T.pageBg }]}>
      <DomainHeader title={TITLE} color={T.accent} icon={ICON} />

      <ScrollView
        ref={scrollView}
        contentContainerStyle={[styles.content, { paddingBottom: bottomPad }]}
        keyboardShouldPersistTaps="handled"
      >
        <View
          style={[styles.summary, { backgroundColor: T.red + "1F", borderColor: T.red + "33" }]}
        >
          <Text style={[styles.summaryText, { color: T.textBright }]}>
            {erasureSummary(preview)}
          </Text>
          <Text style={[styles.summaryNote, { color: T.text }]}>{SAVE_FIRST_NOTE}</Text>
        </View>

        <DeletionConsequences preview={preview} />

        <DeletionBlockers blockers={blocked} />

        {authoredContent ? (
          <View style={styles.section}>
            <Text style={[styles.sectionLabel, { color: T.textDim }]}>SHARED SPACES</Text>
            <View style={[styles.card, { backgroundColor: T.surface, borderColor: T.border }]}>
              {authoredContent.offered ? (
                <ToggleRow
                  label="Also delete my messages and comments in shared spaces"
                  sub={authoredContent.note}
                  value={form.deleteAuthoredContent}
                  onValueChange={(deleteAuthoredContent) => update({ deleteAuthoredContent })}
                />
              ) : (
                <Text style={[styles.choiceNote, { color: T.text }]}>{authoredContent.note}</Text>
              )}
            </View>
          </View>
        ) : null}

        {blocked.length === 0 ? (
          <View style={styles.section}>
            <Text style={[styles.sectionLabel, { color: T.textDim }]}>CONFIRM IT IS YOU</Text>
            <TextInput
              value={form.password}
              onChangeText={(password) => update({ password })}
              placeholder="Password"
              placeholderTextColor={T.textDim}
              style={inputStyle}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              textContentType="password"
              editable={!submitting}
              accessibilityLabel="Password"
              {...focusProps}
            />

            {preview.secondFactorRequired ? (
              <>
                <TextInput
                  value={form.secondFactorCode}
                  onChangeText={(secondFactorCode) => update({ secondFactorCode })}
                  placeholder={usingRecoveryCode ? "Recovery code" : "6-digit code"}
                  placeholderTextColor={T.textDim}
                  style={inputStyle}
                  keyboardType={usingRecoveryCode ? "default" : "number-pad"}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete={usingRecoveryCode ? "off" : "one-time-code"}
                  editable={!submitting}
                  accessibilityLabel={usingRecoveryCode ? "Recovery code" : "Verification code"}
                  {...focusProps}
                />
                <Text style={[styles.hint, { color: T.textDim }]}>
                  {usingRecoveryCode
                    ? "Enter one of your recovery codes."
                    : "Enter the code from your authenticator app."}
                </Text>
                <TouchableOpacity
                  onPress={() =>
                    update({
                      secondFactorMethod: usingRecoveryCode ? "totp" : "recovery_code",
                      secondFactorCode: "",
                    })
                  }
                  disabled={submitting}
                  activeOpacity={0.7}
                  style={styles.linkTarget}
                  accessibilityRole="button"
                >
                  <Text style={[styles.link, { color: T.accent }]}>
                    {usingRecoveryCode
                      ? "Use an authenticator code instead"
                      : "Use a recovery code instead"}
                  </Text>
                </TouchableOpacity>
              </>
            ) : null}

            <Text style={[styles.sectionLabel, styles.confirmLabel, { color: T.textDim }]}>
              TYPE YOUR EMAIL ADDRESS TO CONFIRM
            </Text>
            <TextInput
              value={form.confirmEmail}
              onChangeText={(confirmEmail) => update({ confirmEmail })}
              placeholder={accountEmail}
              placeholderTextColor={T.textDim}
              style={[inputStyle, emailMismatch ? { borderColor: T.red } : null]}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              editable={!submitting}
              accessibilityLabel="Your email address"
              {...focusProps}
            />
            {emailMismatch ? (
              <AnnouncedText style={[styles.hint, { color: T.red }]}>
                This does not match the email address of your account.
              </AnnouncedText>
            ) : null}
          </View>
        ) : null}

        {error ? (
          <View
            style={[styles.errorBox, { backgroundColor: T.red + "1F", borderColor: T.red + "33" }]}
          >
            <AnnouncedText style={[styles.errorText, { color: T.red }]}>{error}</AnnouncedText>
          </View>
        ) : null}

        <TouchableOpacity
          style={[
            styles.submit,
            { backgroundColor: canSubmit || submitting ? T.red : T.surfaceHover },
          ]}
          onPress={() => void submit(form, preview)}
          disabled={!canSubmit}
          activeOpacity={0.8}
          accessibilityRole="button"
          // Android keeps announcing a busy state after it ends, so the label carries the progress.
          accessibilityLabel={submitting ? "Deleting account" : "Delete account"}
          accessibilityState={{ disabled: !canSubmit }}
        >
          {submitting ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={[styles.submitText, { color: canSubmit ? "#fff" : T.textDim }]}>
              Delete account
            </Text>
          )}
        </TouchableOpacity>
        {blocked.length > 0 ? (
          <Text style={[styles.hint, styles.centered, { color: T.textDim }]}>
            Resolve the items above to continue.
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  content: { padding: 20, gap: 22 },
  summary: {
    gap: 6,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  summaryText: { fontSize: 14, fontFamily: FONT.medium, lineHeight: 20 },
  summaryNote: { fontSize: 13, fontFamily: FONT.regular, lineHeight: 19 },
  section: { gap: 10 },
  sectionLabel: { fontSize: 11, fontFamily: FONT.semibold, letterSpacing: 0.8 },
  confirmLabel: { marginTop: 12 },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  choiceNote: { fontSize: 13, fontFamily: FONT.regular, lineHeight: 19, padding: 14 },
  input: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 15,
    fontFamily: FONT.medium,
  },
  hint: { fontSize: 12, fontFamily: FONT.regular, lineHeight: 17 },
  centered: { textAlign: "center" },
  linkTarget: { minHeight: 44, justifyContent: "center" },
  link: { fontSize: 13, fontFamily: FONT.medium },
  errorBox: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10 },
  errorText: { fontSize: 13, fontFamily: FONT.medium },
  submit: { height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  submitText: { fontSize: 15, fontFamily: FONT.semibold },
});
