import React, { useMemo, useState } from "react";
import { StyleSheet, Switch, TextInput, View } from "react-native";
import { Minus, Plus } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Chip } from "@shared/components/Chip";
import { IconButton } from "@shared/components/IconButton";
import { SectionHeader } from "@shared/components/SectionHeader";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS } from "@theme/platform";
import { GUTTER, SPACE } from "@theme/tokens";
import { FONT, TYPE } from "@theme/typography";
import {
  parseModelParamsSchema,
  type BooleanParamSpec,
  type EnumParamSpec,
  type ModelParamValues,
  type NumberParamSpec,
  type ParamSpec,
  type ParamValue,
} from "@features/agents/modelParamsSchema";

const STEPPER = 44;

const PARAM_LABELS: Record<string, string> = {
  temperature: "Temperature",
  top_p: "Top P",
  top_k: "Top K",
  max_tokens: "Max tokens",
  reasoning_effort: "Reasoning effort",
  aspect_ratio: "Aspect ratio",
  resolution: "Resolution",
  quality: "Quality",
  background: "Background",
  output_format: "File format",
  moderation: "Moderation",
  person_generation: "People in images",
};

const PARAM_HELP: Record<string, string> = {
  temperature: "Sampling randomness. Lower is more focused, higher is more varied.",
  top_p: "Limits sampling to the most likely tokens that add up to this probability.",
  top_k: "Limits sampling to the K most likely tokens.",
  max_tokens: "Caps the length of the reply, in output tokens. Not a reasoning budget.",
  reasoning_effort: "How much the model thinks before answering.",
  parallel_tool_calls: "Lets the model request several tool calls in a single turn.",
  aspect_ratio: "Shape of generated images.",
  resolution: "Output size. Higher tiers cost several times more per image.",
  quality: "Rendering effort. High costs substantially more than low.",
  background: "Transparent produces a cut-out with no backdrop.",
  output_format: "File type the image is stored as.",
  moderation: "Content-filter strictness the provider applies.",
  person_generation: "Whether the provider may render people.",
};

function paramLabel(key: string): string {
  if (PARAM_LABELS[key]) return PARAM_LABELS[key];
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function enumOptionLabel(key: string, member: string, members: string[]): string {
  if (key === "reasoning_effort") {
    const plainOnOff = members.length === 2 && members.includes("off") && members.includes("on");
    if (plainOnOff) return member === "off" ? "Off" : "On";
  }
  return member.charAt(0).toUpperCase() + member.slice(1);
}

const scalarValue = (
  value: ParamValue | Record<string, ParamValue> | undefined,
): ParamValue | undefined => (typeof value === "object" ? undefined : value);

/**
 * Retarget a spec's `default` at the value this form inherits when a knob is
 * unset, so an override form shows the layer it sits on (the agent's own
 * setting) rather than the provider default the builder already moved away from.
 */
function withInherited(spec: ParamSpec, inherited: ParamValue | undefined): ParamSpec {
  if (inherited === undefined) return spec;
  switch (spec.type) {
    case "enum":
      return typeof inherited === "string" && spec.enum.includes(inherited)
        ? { ...spec, default: inherited }
        : spec;
    case "boolean":
      return typeof inherited === "boolean" ? { ...spec, default: inherited } : spec;
    default:
      return typeof inherited === "number" ? { ...spec, default: inherited } : spec;
  }
}

type ParamRowProps = {
  label: string;
  help?: string;
  isSet: boolean;
  disabled: boolean;
  onReset: () => void;
  /** Sits beside the label, for a control as small as a switch. */
  inline?: React.ReactNode;
  children?: React.ReactNode;
};

function ParamRow({ label, help, isSet, disabled, onReset, inline, children }: ParamRowProps) {
  return (
    <View style={styles.param}>
      <View style={styles.paramHead}>
        <AppText variant="body" style={styles.paramLabel}>
          {label}
        </AppText>
        {isSet ? (
          <Touch
            onPress={onReset}
            disabled={disabled}
            hitSlop={SPACE.md}
            accessibilityLabel={`Reset ${label}`}
          >
            <AppText variant="footnote" weight="semibold" tone="accent">
              Reset
            </AppText>
          </Touch>
        ) : (
          <AppText variant="footnote" tone="secondary">
            Default
          </AppText>
        )}
        {inline}
      </View>
      {children}
      {help ? (
        <AppText variant="footnote" tone="secondary">
          {help}
        </AppText>
      ) : null}
    </View>
  );
}

function NumberParamControl({
  paramKey,
  spec,
  value,
  disabled,
  onCommit,
  onReset,
}: {
  paramKey: string;
  spec: NumberParamSpec;
  value: number | undefined;
  disabled: boolean;
  onCommit: (value: number) => void;
  onReset: () => void;
}) {
  const T = useTheme();
  const { control } = useFills();
  // Held while the field has focus so a half-typed "0." is not clamped away
  // mid-keystroke; committed on blur.
  const [draft, setDraft] = useState<string | null>(null);
  const step = spec.step ?? (spec.type === "integer" ? 1 : 0.1);

  const clamp = (n: number): number => {
    let next = spec.type === "integer" ? Math.round(n) : n;
    if (spec.minimum !== undefined) next = Math.max(spec.minimum, next);
    if (spec.maximum !== undefined) next = Math.min(spec.maximum, next);
    // Float steps accumulate representation error; two decimals covers every
    // knob the catalog declares.
    return spec.type === "integer" ? next : Math.round(next * 100) / 100;
  };

  const commit = (text: string) => {
    setDraft(null);
    if (text.trim() === "") {
      if (value !== undefined) onReset();
      return;
    }
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return;
    const next = clamp(parsed);
    if (next !== value) onCommit(next);
  };

  const nudge = (direction: 1 | -1) => {
    const base = value ?? spec.default ?? spec.minimum ?? 0;
    const next = clamp(base + direction * step);
    if (next !== value) onCommit(next);
  };

  return (
    <ParamRow
      label={paramLabel(paramKey)}
      help={PARAM_HELP[paramKey]}
      isSet={value !== undefined}
      disabled={disabled}
      onReset={onReset}
    >
      <View style={styles.numberRow}>
        <IconButton
          icon={Minus}
          label={`Lower ${paramLabel(paramKey)}`}
          kind="soft"
          size={STEPPER}
          iconSize={20}
          onPress={() => nudge(-1)}
          disabled={disabled}
        />
        <TextInput
          value={draft ?? (value !== undefined ? String(value) : "")}
          onChangeText={setDraft}
          onBlur={() => commit(draft ?? "")}
          onSubmitEditing={() => commit(draft ?? "")}
          placeholder={spec.default !== undefined ? String(spec.default) : "auto"}
          placeholderTextColor={T.textFaint}
          keyboardType="numeric"
          editable={!disabled}
          accessibilityLabel={paramLabel(paramKey)}
          style={[styles.numberInput, { color: T.text, backgroundColor: control }]}
        />
        <IconButton
          icon={Plus}
          label={`Raise ${paramLabel(paramKey)}`}
          kind="soft"
          size={STEPPER}
          iconSize={20}
          onPress={() => nudge(1)}
          disabled={disabled}
        />
      </View>
    </ParamRow>
  );
}

function EnumParamControl({
  paramKey,
  spec,
  value,
  disabled,
  onCommit,
  onReset,
}: {
  paramKey: string;
  spec: EnumParamSpec;
  value: string | undefined;
  disabled: boolean;
  onCommit: (value: string) => void;
  onReset: () => void;
}) {
  return (
    <ParamRow
      label={paramLabel(paramKey)}
      help={PARAM_HELP[paramKey]}
      isSet={value !== undefined}
      disabled={disabled}
      onReset={onReset}
    >
      <View style={styles.chipRow}>
        {spec.enum.map((member) => (
          <Chip
            key={member}
            label={enumOptionLabel(paramKey, member, spec.enum)}
            selected={(value ?? spec.default) === member}
            onPress={() => onCommit(member)}
            disabled={disabled}
          />
        ))}
      </View>
    </ParamRow>
  );
}

function BooleanParamControl({
  paramKey,
  spec,
  value,
  disabled,
  onCommit,
  onReset,
}: {
  paramKey: string;
  spec: BooleanParamSpec;
  value: boolean | undefined;
  disabled: boolean;
  onCommit: (value: boolean) => void;
  onReset: () => void;
}) {
  const T = useTheme();
  const on = value ?? spec.default ?? false;
  return (
    <ParamRow
      label={paramLabel(paramKey)}
      help={PARAM_HELP[paramKey]}
      isSet={value !== undefined}
      disabled={disabled}
      onReset={onReset}
      inline={
        <Switch
          value={on}
          onValueChange={onCommit}
          disabled={disabled}
          accessibilityLabel={paramLabel(paramKey)}
          trackColor={{ true: T.accent, false: T.surfaceHigh }}
          thumbColor={isIOS ? undefined : on ? T.onAccent : T.outline}
          ios_backgroundColor={T.surfaceHigh}
        />
      }
    />
  );
}

function ParamControl({
  paramKey,
  spec,
  value,
  disabled,
  onCommit,
  onReset,
}: {
  paramKey: string;
  spec: ParamSpec;
  value: ParamValue | undefined;
  disabled: boolean;
  onCommit: (value: ParamValue) => void;
  onReset: () => void;
}) {
  switch (spec.type) {
    case "number":
    case "integer":
      return (
        <NumberParamControl
          paramKey={paramKey}
          spec={spec}
          value={typeof value === "number" ? value : undefined}
          disabled={disabled}
          onCommit={onCommit}
          onReset={onReset}
        />
      );
    case "enum":
      return (
        <EnumParamControl
          paramKey={paramKey}
          spec={spec}
          value={typeof value === "string" ? value : undefined}
          disabled={disabled}
          onCommit={onCommit}
          onReset={onReset}
        />
      );
    case "boolean":
      return (
        <BooleanParamControl
          paramKey={paramKey}
          spec={spec}
          value={typeof value === "boolean" ? value : undefined}
          disabled={disabled}
          onCommit={onCommit}
          onReset={onReset}
        />
      );
  }
}

/**
 * Catalog-driven knob form. Every control is rendered from the model's
 * parameter schema, so a new knob needs no change here.
 */
export function ModelParamsSection({
  schemaJson,
  values,
  onChange,
  disabled = false,
  inheritedValues,
}: {
  schemaJson: string;
  values: ModelParamValues;
  onChange: (values: ModelParamValues) => void;
  disabled?: boolean;
  /** What an unset knob falls back to, when that is not the provider default. */
  inheritedValues?: ModelParamValues;
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const schema = useMemo(() => parseModelParamsSchema(schemaJson), [schemaJson]);

  if (!schema) return null;

  // The catalog reserves some knobs for the agent builder, which only the web has.
  const paramKeys = Object.keys(schema.params).filter(
    (key) => schema.params[key].audience !== "builder",
  );
  const orderedKeys = paramKeys.includes("reasoning_effort")
    ? ["reasoning_effort", ...paramKeys.filter((k) => k !== "reasoning_effort")]
    : paramKeys;
  const providerOptionKeys = Object.keys(schema.providerOptions);
  const providerOptionValues = values.provider_options ?? {};
  const hasAnyValue = Object.keys(values).length > 0;

  if (orderedKeys.length === 0 && providerOptionKeys.length === 0) return null;

  const setParam = (key: string, value: ParamValue) => onChange({ ...values, [key]: value });
  const resetParam = (key: string) => {
    const next = { ...values };
    delete next[key];
    onChange(next);
  };
  const setProviderOption = (key: string, value: ParamValue) =>
    onChange({ ...values, provider_options: { ...providerOptionValues, [key]: value } });
  const resetProviderOption = (key: string) => {
    const nested = { ...providerOptionValues };
    delete nested[key];
    const next = { ...values };
    if (Object.keys(nested).length > 0) next.provider_options = nested;
    else delete next.provider_options;
    onChange(next);
  };

  return (
    <View>
      {orderedKeys.map((key) => (
        <ParamControl
          key={key}
          paramKey={key}
          spec={withInherited(schema.params[key], scalarValue(inheritedValues?.[key]))}
          value={scalarValue(values[key])}
          disabled={disabled}
          onCommit={(value) => setParam(key, value)}
          onReset={() => resetParam(key)}
        />
      ))}

      {providerOptionKeys.length > 0 ? (
        <>
          <SectionHeader
            title="Advanced, for this provider"
            collapsed={!advancedOpen}
            onToggle={() => setAdvancedOpen((open) => !open)}
          />
          {advancedOpen
            ? providerOptionKeys.map((key) => (
                <ParamControl
                  key={key}
                  paramKey={key}
                  spec={withInherited(
                    schema.providerOptions[key],
                    inheritedValues?.provider_options?.[key],
                  )}
                  value={providerOptionValues[key]}
                  disabled={disabled}
                  onCommit={(value) => setProviderOption(key, value)}
                  onReset={() => resetProviderOption(key)}
                />
              ))
            : null}
        </>
      ) : null}

      {hasAnyValue ? (
        <Touch
          onPress={() => onChange({})}
          disabled={disabled}
          style={styles.resetAll}
          accessibilityLabel="Reset all parameters"
        >
          <AppText variant="subhead" weight="semibold" tone="accent">
            Reset all
          </AppText>
        </Touch>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  param: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md, gap: SPACE.sm },
  paramHead: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  paramLabel: { flex: 1 },
  numberRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  numberInput: {
    flex: 1,
    height: STEPPER,
    borderRadius: 12,
    paddingHorizontal: SPACE.md,
    // Android gives a TextInput its own vertical padding and font padding on
    // top of the fixed height, which clips the glyphs; zero both and let the
    // height centre the line.
    paddingVertical: 0,
    includeFontPadding: false,
    textAlignVertical: "center",
    fontSize: TYPE.body.fontSize,
    fontWeight: FONT.medium,
    textAlign: "center",
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  resetAll: { minHeight: 48, justifyContent: "center", paddingHorizontal: GUTTER },
});
