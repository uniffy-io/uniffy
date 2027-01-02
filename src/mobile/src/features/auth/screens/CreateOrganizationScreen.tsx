import React, { useRef, useState } from "react";
import { StyleSheet, type TextInput } from "react-native";
import { FormNotice } from "@shared/components/FormNotice";
import {
  slugFromInput,
  slugFromName,
  type CreateOrganizationField,
} from "@features/auth/createOrganizationForm";
import { useCreateOrganization } from "@features/auth/useMyOrganizations";
import { Button } from "@shared/components/Button";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { TextField } from "@shared/components/TextField";
import { GUTTER, SPACE } from "@theme/tokens";

const MAX_LENGTH = 255;

export function CreateOrganizationScreen() {
  const { submit, submitting, failure, created } = useCreateOrganization();
  const slugInput = useRef<TextInput>(null);

  const [name, setName] = useState("");
  // Null while untouched, so the slug keeps following the name.
  const [customSlug, setCustomSlug] = useState<string | null>(null);
  const slug = customSlug ?? slugFromName(name);
  const trimmedName = name.trim();
  const ready = created || trimmedName.length > 0;

  const fieldError = (field: CreateOrganizationField) =>
    failure?.field === field ? failure.message : null;

  const handleSubmit = () => {
    if (!ready || submitting) return;
    void submit({ name: trimmedName, slug: slugFromName(slug) || undefined });
  };

  return (
    <Screen background="grouped" header={<ScreenHeader title="New organization" />}>
      <ScreenScroll keyboard gap={SPACE.lg} contentContainerStyle={styles.form}>
        {failure && failure.field === null ? <FormNotice>{failure.message}</FormNotice> : null}
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          placeholder="Acme Inc."
          error={fieldError("name")}
          maxLength={MAX_LENGTH}
          editable={!created && !submitting}
          autoFocus
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => slugInput.current?.focus()}
          accessibilityLabel="Organization name"
        />
        <TextField
          ref={slugInput}
          label="Short name for links"
          help="Lowercase letters, digits and hyphens."
          value={slug}
          onChangeText={(value) => setCustomSlug(slugFromInput(value))}
          placeholder="acme"
          error={fieldError("slug")}
          maxLength={MAX_LENGTH}
          editable={!created && !submitting}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={handleSubmit}
          accessibilityLabel="Organization slug"
        />
        <Button
          full
          label={created ? "Open organization" : "Create organization"}
          onPress={handleSubmit}
          disabled={!ready}
          busy={submitting}
        />
      </ScreenScroll>
    </Screen>
  );
}

const styles = StyleSheet.create({ form: { paddingHorizontal: GUTTER } });
