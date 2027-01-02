import React, { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { TextInput } from "react-native";
import { Hash, Lock } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { router, useLocalSearchParams } from "expo-router";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { PartRow } from "@shared/components/PartState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { TextField } from "@shared/components/TextField";
import { alertFailure } from "@shared/lib/alertFailure";
import { openRoute } from "@shared/navigation/openRoute";
import { GUTTER, SPACE } from "@theme/tokens";
import type { ChannelType } from "@features/chat/chatSerializer";
import { useCategories } from "@features/chat/useChat";
import { useCreateChannel } from "@features/chat/useChatMutations";

const TYPES: { key: ChannelType; label: string; hint: string; icon: PhosphorIcon }[] = [
  { key: "PUBLIC", label: "Public", hint: "Anyone here can find and join it", icon: Hash },
  { key: "PRIVATE", label: "Private", hint: "Only people you invite can see it", icon: Lock },
];

export function CreateChannelScreen() {
  const params = useLocalSearchParams<{ categoryId?: string }>();
  const createChannel = useCreateChannel();
  const categoriesQuery = useCategories();
  const categories = categoriesQuery.data ?? [];
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<ChannelType>("PUBLIC");
  const [categoryId, setCategoryId] = useState(params.categoryId ?? "");
  const [choosingCategory, setChoosingCategory] = useState(false);
  const descriptionRef = useRef<TextInput>(null);
  // Someone may have deleted the category in the meantime, and the server would refuse it.
  const category = categories.find((candidate) => candidate.id === categoryId);

  const canSave = name.trim().length > 0 && !createChannel.isPending;

  const handleCreate = () => {
    if (!canSave) return;
    createChannel.mutate(
      {
        name: name.trim(),
        channelType: type,
        description: description.trim() || undefined,
        categoryId: category?.id,
      },
      {
        onSuccess: (res) => {
          const channelId = res.channel?.id;
          if (channelId) openRoute(`/chat/${channelId}`);
          else router.back();
        },
        onError: alertFailure("Could not create the channel", "The channel was not created."),
      },
    );
  };

  return (
    <Screen
      background="grouped"
      header={
        <ScreenHeader
          title="New channel"
          primary={{
            label: "Create",
            onPress: handleCreate,
            disabled: !canSave,
            busy: createChannel.isPending,
          }}
        />
      }
    >
      <ScreenScroll keyboard contentContainerStyle={styles.content}>
        <View style={styles.fields}>
          <TextField
            label="Name"
            value={name}
            onChangeText={setName}
            placeholder="design-team"
            leading={type === "PRIVATE" ? Lock : Hash}
            autoFocus
            autoCapitalize="none"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => descriptionRef.current?.focus()}
          />
          <TextField
            ref={descriptionRef}
            label="Description"
            value={description}
            onChangeText={setDescription}
            placeholder="What is this channel about? Optional."
            multiline
          />
        </View>
        <ListGroup title="Who can see it">
          {TYPES.map(({ key, label, hint, icon }) => (
            <ListRow
              key={key}
              icon={icon}
              title={label}
              subtitle={hint}
              selected={type === key}
              accessibilityRole="radio"
              checked={type === key}
              onPress={() => setType(key)}
            />
          ))}
        </ListGroup>
        {categories.length > 0 ? (
          <ListGroup>
            <ListRow
              title="Category"
              value={category?.name ?? "None"}
              chevron
              onPress={() => setChoosingCategory(true)}
            />
          </ListGroup>
        ) : categoriesQuery.data ? null : (
          <ListGroup>
            <PartRow title="Category" query={categoriesQuery} />
          </ListGroup>
        )}
      </ScreenScroll>
      <ChoiceSheet
        visible={choosingCategory}
        onClose={() => setChoosingCategory(false)}
        title="Category"
        choices={[
          { value: "", label: "None", muted: true },
          ...categories.map(({ id, name: label }) => ({ value: id, label })),
        ]}
        value={category?.id ?? ""}
        onSelect={setCategoryId}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: SPACE.sm },
  fields: { paddingHorizontal: GUTTER, gap: SPACE.lg },
});
