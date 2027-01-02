import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { ArrowsClockwise, Image as ImageIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { useTheme } from "@shared/hooks/useTheme";
import { userFacingError } from "@shared/lib/userFacingError";
import { useAuth } from "@core/providers/AuthContext";
import { SPACE } from "@theme/tokens";
import { runtimeApi } from "@features/agents/agentsApi";
import { formatImageCost, type ImageGenerationMeta } from "@features/agents/imageMeta";

const RATIO_PRESETS: { label: string; patch: Record<string, string> }[] = [
  { label: "Square (1:1)", patch: { aspect_ratio: "1:1" } },
  { label: "Landscape (16:9)", patch: { aspect_ratio: "16:9" } },
  { label: "Portrait (9:16)", patch: { aspect_ratio: "9:16" } },
];

const QUALITY_PRESETS: { label: string; patch: Record<string, string> }[] = [
  { label: "Higher resolution (2K)", patch: { resolution: "2K" } },
  { label: "Highest quality", patch: { quality: "high" } },
];

/** Only offer a change that would actually differ from what produced this image. */
function applicablePresets(
  presets: { label: string; patch: Record<string, string> }[],
  params: Record<string, string>,
) {
  return presets.filter(({ patch }) =>
    Object.entries(patch).some(([key, value]) => params[key] !== value),
  );
}

/**
 * Params, cost and a regenerate menu for a generated image, driven by the
 * `tool_meta` the image tool stamps on its result row. Regenerating is a direct
 * re-run of the tool under the caller's identity, not an LLM turn.
 */
export function GeneratedImageCard({
  meta,
  channelId,
  messageId,
}: {
  meta: ImageGenerationMeta;
  channelId: string;
  messageId: string;
}) {
  const T = useTheme();
  const { organizationId } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const facts = [
    meta.params.aspect_ratio,
    meta.params.resolution,
    meta.params.quality,
    meta.cost !== null ? formatImageCost(meta.cost) : null,
  ].filter((fact): fact is string => !!fact && fact !== "auto");

  const presets = [
    ...applicablePresets(RATIO_PRESETS, meta.params),
    ...applicablePresets(QUALITY_PRESETS, meta.params),
  ];

  const regenerate = async (patch: Record<string, string>) => {
    setMenuOpen(false);
    setPending(true);
    try {
      await runtimeApi.regenerateImage({
        organizationId: organizationId!,
        channelId,
        messageId,
        paramsPatch: JSON.stringify(patch),
      });
    } catch (error) {
      Alert.alert("Could not regenerate", userFacingError(error, "The image was not regenerated."));
    } finally {
      setPending(false);
    }
  };

  return (
    <View style={styles.row}>
      <ImageIcon size={16} color={T.textDim} />
      <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.facts}>
        {facts.length > 0 ? facts.join(", ") : meta.model}
      </AppText>
      {presets.length > 0 ? (
        <Button
          size="small"
          kind="secondary"
          icon={ArrowsClockwise}
          label="Again"
          accessibilityLabel="Generate the image again"
          busy={pending}
          onPress={() => setMenuOpen(true)}
        />
      ) : null}

      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
        <SheetHeader title="Generate again" />
        {presets.map(({ label, patch }) => (
          <SheetRow key={label} title={label} onPress={() => void regenerate(patch)} />
        ))}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, marginTop: SPACE.xs },
  facts: { flexShrink: 1 },
});
