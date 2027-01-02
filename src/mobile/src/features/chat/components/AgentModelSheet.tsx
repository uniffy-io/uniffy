import React, { useMemo } from "react";
import { StyleSheet } from "react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { SectionHeader } from "@shared/components/SectionHeader";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { GUTTER, SPACE } from "@theme/tokens";
import {
  useAgentModels,
  useAgentImageModels,
  IMAGE_GENERATION_TOOL,
  type AgentModelOption,
} from "@features/agents/useAgents";
import type { SerializedAgent } from "@features/agents/agentSerializer";
import { ModelParamsSection } from "@features/agents/components/ModelParamsSection";
import {
  parseModelParamValues,
  parseModelParamsSchema,
  stripInvalidParams,
  type ModelParamValues,
} from "@features/agents/modelParamsSchema";
import {
  useChannelAgentConfig,
  useUpdateChannelAgentConfig,
} from "@features/chat/useChannelAgentConfig";

/**
 * Params to send alongside a model switch, mirroring the backend: stored params
 * are stripped per the next effective model, but when that model has no
 * client-visible schema (name-only agent on the org default, stale list) they
 * are left untouched and the backend strips per the real effective model.
 * `undefined` = omit the field from the update.
 */
function paramsForModelSwitch(
  models: AgentModelOption[],
  nextModelId: string,
  primaryModel: string,
  current: ModelParamValues,
): ModelParamValues | undefined {
  if (Object.keys(current).length === 0) return undefined;
  const nextId = nextModelId || primaryModel;
  const schemaJson = models.find((m) => m.id === nextId)?.parameterSchemaJson ?? "";
  if (!schemaJson) return undefined;
  return stripInvalidParams(parseModelParamsSchema(schemaJson), current);
}

export function AgentModelSheet({
  visible,
  channelId,
  agent,
  onClose,
}: {
  visible: boolean;
  channelId: string;
  agent: SerializedAgent | undefined;
  onClose: () => void;
}) {
  const agentId = agent?.id ?? "";
  // Loaded as soon as the agent DM opens, not on sheet open: the sheet is
  // mounted for the whole chat, so waiting for `visible` shows an empty list first.
  const configQuery = useChannelAgentConfig(channelId, agentId, !!agentId);
  const update = useUpdateChannelAgentConfig(channelId, agentId);
  const modelsQuery = useAgentModels(agent?.primaryProviderKeyId ?? "", !!agentId);

  // The image tool has to be on for the agent's image model to generate
  // anything here, so there is nothing to tune when it is off.
  const imageEnabled = !!agent?.imageModel && !!agent?.enabledTools.includes(IMAGE_GENERATION_TOOL);
  const imageModelsQuery = useAgentImageModels(agent?.imageProviderKeyId ?? "", imageEnabled);

  const models = useMemo(() => modelsQuery.data ?? [], [modelsQuery.data]);
  const config = configQuery.data;
  const modelOverride = config?.modelOverride ?? "";
  const effectiveModelId = modelOverride || agent?.primaryModel || "";

  const schemaJson = useMemo(
    () => models.find((m) => m.id === effectiveModelId)?.parameterSchemaJson ?? "",
    [models, effectiveModelId],
  );
  const imageSchemaJson = useMemo(() => {
    if (!imageEnabled) return "";
    return (
      (imageModelsQuery.data ?? []).find((m) => m.id === agent?.imageModel)
        ?.imageParameterSchemaJson ?? ""
    );
  }, [imageEnabled, imageModelsQuery.data, agent?.imageModel]);

  // An unset knob falls through to the agent's own configuration, so that is
  // what the controls show as their baseline - not the provider default the
  // builder may already have moved away from.
  const agentParams = useMemo(
    () => parseModelParamValues(agent?.modelParams ?? ""),
    [agent?.modelParams],
  );
  const agentImageParams = useMemo(
    () => parseModelParamValues(agent?.imageParams ?? ""),
    [agent?.imageParams],
  );

  const pickModel = (modelId: string) => {
    if (modelId === modelOverride) return;
    update.mutate({
      modelOverride: modelId,
      modelParams: paramsForModelSwitch(
        models,
        modelId,
        agent?.primaryModel ?? "",
        config?.modelParams ?? {},
      ),
    });
  };

  const overrideInList = !modelOverride || models.some((m) => m.id === modelOverride);
  const loading = configQuery.isPending || modelsQuery.isPending;
  const disabled = update.isPending || !config;

  const failed = configQuery.isError || modelsQuery.isError;

  return (
    <BottomSheet visible={visible} onClose={onClose} style={styles.sheet}>
      <SheetHeader title="Model for this chat" busy={update.isPending} />

      {failed ? (
        <ErrorState
          title="Models could not be loaded"
          onRetry={() => {
            void configQuery.refetch();
            void modelsQuery.refetch();
          }}
          retrying={configQuery.isFetching || modelsQuery.isFetching}
        />
      ) : loading ? (
        <LoadingState rows={5} leading="none" />
      ) : (
        <SheetScroll contentContainerStyle={styles.content}>
          <SheetRow
            title="Agent default"
            subtitle={agent?.primaryModel || undefined}
            selected={!modelOverride}
            onPress={() => pickModel("")}
          />
          {overrideInList ? null : (
            <SheetRow title={modelOverride} subtitle="Unavailable" selected onPress={() => {}} />
          )}
          {models.map((m: AgentModelOption) => (
            <SheetRow
              key={m.id}
              title={m.displayName || m.id}
              subtitle={m.provider}
              selected={modelOverride === m.id}
              onPress={() => pickModel(m.id)}
            />
          ))}
          {models.length === 0 ? <Notice>No models available.</Notice> : null}

          <SectionHeader title="Parameters" style={styles.section} />
          {schemaJson ? (
            <ModelParamsSection
              schemaJson={schemaJson}
              values={config?.modelParams ?? {}}
              inheritedValues={agentParams}
              disabled={disabled}
              onChange={(next) => update.mutate({ modelParams: next })}
            />
          ) : effectiveModelId ? (
            <Notice>This model has no parameters to change.</Notice>
          ) : (
            <Notice>
              This agent follows the default model of the organization. Pick a model for this chat
              to change its parameters.
            </Notice>
          )}

          {imageSchemaJson ? (
            <>
              <SectionHeader title="Image generation" style={styles.section} />
              <ModelParamsSection
                schemaJson={imageSchemaJson}
                values={config?.imageParams ?? {}}
                inheritedValues={agentImageParams}
                disabled={disabled}
                onChange={(next) => update.mutate({ imageParams: next })}
              />
            </>
          ) : null}
        </SheetScroll>
      )}
    </BottomSheet>
  );
}

function Notice({ children }: { children: string }) {
  return (
    <AppText variant="subhead" tone="secondary" style={styles.notice}>
      {children}
    </AppText>
  );
}

const styles = StyleSheet.create({
  // The parameters are tall enough that the sheet needs a fixed height, or it
  // grows past the screen as sections appear.
  sheet: { height: "80%", maxHeight: "80%" },
  content: { paddingBottom: SPACE.xxl },
  section: { paddingTop: SPACE.xxl },
  notice: { paddingHorizontal: GUTTER },
});
