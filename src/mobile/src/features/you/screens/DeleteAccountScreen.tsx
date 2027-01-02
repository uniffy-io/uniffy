import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { WarningCircle } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import {
  OTHER_METHOD_LABEL,
  SecondFactorField,
  otherMethod,
} from "@features/auth/components/SecondFactorField";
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
import type { AccountDeletionPreview } from "@features/you/accountDeletionSerializer";
import { useAccountDeletionPreview, useDeleteAccount } from "@features/you/useAccountDeletion";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { ErrorState } from "@shared/components/ErrorState";
import { FormNotice } from "@shared/components/FormNotice";
import { ListGroup } from "@shared/components/ListGroup";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { TextField } from "@shared/components/TextField";
import { ToggleRow } from "@shared/components/ToggleRow";
import { useTheme } from "@shared/hooks/useTheme";
import { readState } from "@shared/lib/failedRead";
import { softFill } from "@theme/contrast";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

export function DeleteAccountScreen() {
  const previewQuery = useAccountDeletionPreview();
  const preview = previewQuery.data;
  const unsupported = !preview && deletionUnsupported(previewQuery.error);

  return (
    <Screen background="grouped" header={<ScreenHeader title="Delete account" />}>
      <ScreenScroll
        keyboard
        state={readState(previewQuery)}
        error={
          <ErrorState
            title={unsupported ? "Not available here" : undefined}
            text={
              unsupported
                ? DELETION_UNSUPPORTED_MESSAGE
                : "What deleting your account would do could not be loaded."
            }
            onRetry={unsupported ? undefined : () => void previewQuery.refetch()}
            retrying={previewQuery.isFetching}
          />
        }
      >
        {preview ? <Review preview={preview} /> : null}
      </ScreenScroll>
    </Screen>
  );
}

function Review({ preview }: { preview: AccountDeletionPreview }) {
  const accountEmail = useAuth().user?.email ?? "";
  const { submit, submitting, error, clearError } = useDeleteAccount();
  const [form, setForm] = useState<DeletionForm>(EMPTY_DELETION_FORM);

  const blockers = deletionBlockers(preview);
  const authoredContent = authoredContentChoice(preview);
  const canSubmit = canSubmitDeletion({ preview, accountEmail, form });
  const update = (patch: Partial<DeletionForm>) => {
    clearError();
    setForm((current) => ({ ...current, ...patch }));
  };

  return (
    <>
      <Warning title={erasureSummary(preview)} text={SAVE_FIRST_NOTE} />
      <DeletionConsequences preview={preview} />
      <DeletionBlockers blockers={blockers} />

      {authoredContent ? (
        <ListGroup title="Shared spaces">
          {authoredContent.offered ? (
            <ToggleRow
              label="Also delete my messages and comments in shared spaces"
              sub={authoredContent.note}
              value={form.deleteAuthoredContent}
              onValueChange={(deleteAuthoredContent) => update({ deleteAuthoredContent })}
            />
          ) : (
            <AppText variant="callout" style={styles.padded}>
              {authoredContent.note}
            </AppText>
          )}
        </ListGroup>
      ) : null}

      {blockers.length === 0 ? (
        <Confirmation
          form={form}
          accountEmail={accountEmail}
          secondFactorRequired={preview.secondFactorRequired}
          editable={!submitting}
          onChange={update}
        />
      ) : null}

      <View style={styles.submit}>
        {error ? <FormNotice>{error}</FormNotice> : null}
        <Button
          full
          kind="danger"
          label="Delete account"
          onPress={() => void submit(form, preview)}
          disabled={!canSubmit}
          busy={submitting}
          // Android keeps announcing a busy state after it ends, so the label carries the progress.
          accessibilityLabel={submitting ? "Deleting account" : "Delete account"}
        />
        {blockers.length > 0 ? (
          <AppText variant="footnote" tone="secondary" style={styles.centered}>
            Resolve the items above to continue.
          </AppText>
        ) : null}
      </View>
    </>
  );
}

function Warning({ title, text }: { title: string; text: string }) {
  const T = useTheme();
  return (
    <View style={[styles.warning, { backgroundColor: softFill(T.red, T) }]}>
      <WarningCircle size={24} color={T.red} />
      <View style={styles.warningText}>
        <AppText variant="headline">{title}</AppText>
        <AppText variant="callout">{text}</AppText>
      </View>
    </View>
  );
}

function Confirmation({
  form,
  accountEmail,
  secondFactorRequired,
  editable,
  onChange,
}: {
  form: DeletionForm;
  accountEmail: string;
  secondFactorRequired: boolean;
  editable: boolean;
  onChange: (patch: Partial<DeletionForm>) => void;
}) {
  return (
    <View style={styles.fields}>
      <AppText variant="title3" accessibilityRole="header">
        Confirm that it is you
      </AppText>
      <TextField
        label="Password"
        value={form.password}
        onChangeText={(password) => onChange({ password })}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        editable={editable}
      />

      {secondFactorRequired ? (
        <View style={styles.secondFactor}>
          <SecondFactorField
            value={{ code: form.secondFactorCode, method: form.secondFactorMethod }}
            onChangeCode={(secondFactorCode) => onChange({ secondFactorCode })}
            editable={editable}
          />
          <Button
            kind="plain"
            size="small"
            label={OTHER_METHOD_LABEL[form.secondFactorMethod]}
            onPress={() => {
              const { code, method } = otherMethod(form.secondFactorMethod);
              onChange({ secondFactorMethod: method, secondFactorCode: code });
            }}
            disabled={!editable}
          />
        </View>
      ) : null}

      <TextField
        label="Type your email address to confirm"
        error={
          emailDiverges(form.confirmEmail, accountEmail)
            ? "This does not match the email address of your account."
            : null
        }
        value={form.confirmEmail}
        onChangeText={(confirmEmail) => onChange({ confirmEmail })}
        placeholder={accountEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        editable={editable}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  warning: {
    flexDirection: "row",
    gap: SPACE.md,
    marginHorizontal: GUTTER,
    padding: SPACE.lg,
    borderRadius: perPlatform(RADIUS.card),
    borderCurve: "continuous",
  },
  warningText: { flex: 1, gap: SPACE.xs },
  padded: { padding: SPACE.lg },
  fields: { gap: SPACE.lg, marginHorizontal: GUTTER },
  secondFactor: { gap: SPACE.sm },
  submit: { gap: SPACE.md, marginHorizontal: GUTTER },
  centered: { textAlign: "center" },
});
