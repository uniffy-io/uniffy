import { useState } from "react";
import { Link } from "react-router-dom";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { useDevices } from "@/features/calls/hooks/useDevices";
import { callErrorMessage } from "@/features/calls/utils/callErrors";
import {
  deviceOptions,
  selectedDevice,
  speakerSelectionSupported,
} from "@/features/calls/utils/deviceOptions";
import {
  BLUR_COST_HINT,
  BLUR_STRENGTH_HINT,
  BLUR_UNSUPPORTED_HINT,
  useBackgroundBlur,
} from "@/features/calls/hooks/useBackgroundBlur";
import { BlurStrengthControl } from "@/features/calls/components/BlurStrengthControl";
import {
  NOISE_SUPPRESSION_HINT,
  NOISE_SUPPRESSION_UNSUPPORTED_HINT,
  useNoiseSuppression,
} from "@/features/calls/hooks/useNoiseSuppression";
import {
  audioInputSelected,
  audioOutputSelected,
  videoInputSelected,
  cameraOnChanged,
  joinMutedChanged,
  ringtoneToggled,
  selectCallPreferences,
} from "@/features/calls/store/callPreferencesSlice";

export function CallsSection() {
  const dispatch = useAppDispatch();
  const preferences = useAppSelector(selectCallPreferences);
  const { audioInputs, videoInputs, audioOutputs, refresh } = useDevices();
  const {
    blur,
    supported: blurSupported,
    available: blurAvailable,
    setBlur,
    strength: blurStrength,
    setStrength: setBlurStrength,
  } = useBackgroundBlur();
  const noise = useNoiseSuppression();
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const revealDevices = async () => {
    setRequesting(true);
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioInputs.length > 0 || videoInputs.length === 0,
        video: videoInputs.length > 0,
      });
      stream.getTracks().forEach((track) => track.stop());
      await refresh();
    } catch (failure) {
      setError(callErrorMessage(failure));
    } finally {
      setRequesting(false);
    }
  };
  const toggles = [
    {
      label: "Incoming ringtone",
      checked: preferences.ringtoneEnabled,
      onChange: (value: boolean) => dispatch(ringtoneToggled(value)),
    },
    {
      label: "Join muted",
      checked: preferences.joinMuted ?? true,
      onChange: (value: boolean) => dispatch(joinMutedChanged(value)),
    },
    {
      label: "Noise suppression",
      description: noise.supported ? NOISE_SUPPRESSION_HINT : NOISE_SUPPRESSION_UNSUPPORTED_HINT,
      checked: noise.enabled,
      onChange: noise.setEnabled,
      disabled: !noise.supported,
    },
    {
      label: "Start with camera on",
      checked: preferences.cameraOn ?? false,
      onChange: (value: boolean) => dispatch(cameraOnChanged(value)),
    },
    {
      label: "Blur background",
      description: blurSupported === false ? BLUR_UNSUPPORTED_HINT : BLUR_COST_HINT,
      checked: blur,
      onChange: setBlur,
      disabled: !blurAvailable,
    },
  ];
  const devices = [
    {
      label: "Microphone",
      items: audioInputs,
      value: preferences.audioInputId,
      change: audioInputSelected,
    },
    {
      label: "Camera",
      items: videoInputs,
      value: preferences.videoInputId,
      change: videoInputSelected,
    },
    {
      label: "Speaker",
      items: audioOutputs,
      value: preferences.audioOutputId,
      change: audioOutputSelected,
    },
  ];
  return (
    <PageContainer data-testid="call-settings">
      <PageHeader title="Calls" />

      <PageSection title="Ringing and joining">
        <SettingGroup>
          {toggles.map(({ label, description, checked, onChange, disabled }) => (
            <SettingRow key={label} title={label} description={description}>
              <ToggleSwitch
                enabled={checked}
                onChange={onChange}
                disabled={disabled}
                ariaLabel={label}
              />
            </SettingRow>
          ))}
          {blur && (
            <SettingRow stackOnMobile title="Blur strength" description={BLUR_STRENGTH_HINT}>
              <BlurStrengthControl value={blurStrength} onChange={setBlurStrength} />
            </SettingRow>
          )}
        </SettingGroup>
      </PageSection>

      <PageSection title="Default devices">
        {error && <Notice tone="danger">{error}</Notice>}
        <Card tone="surface" className="space-y-4 p-4 md:p-5">
          {devices.map(({ label, items, value, change }) => {
            const managedByBrowser = label === "Speaker" && !speakerSelectionSupported;
            return (
              <div key={label} className="grid items-center gap-2 sm:grid-cols-[8rem_1fr]">
                <span className="text-sm text-muted-foreground">{label}</span>
                <Select
                  ariaLabel={`Default ${label.toLowerCase()}`}
                  value={selectedDevice(items, value)}
                  disabled={managedByBrowser}
                  onChange={(id) => dispatch(change(id || null))}
                  options={deviceOptions(label, items, managedByBrowser)}
                  className="min-w-0"
                  triggerClassName="w-full min-w-0"
                />
              </div>
            );
          })}
          <div className="space-y-2 border-t border-border pt-4">
            <Button variant="outline" onClick={() => void revealDevices()} loading={requesting}>
              Allow device access
            </Button>
            <p className="text-xs text-muted-foreground">
              Browser permission reveals device names. Preview capture stops immediately.
            </p>
          </div>
        </Card>
      </PageSection>

      <p className="text-sm text-muted-foreground">
        Type{" "}
        <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
          /call
        </kbd>{" "}
        in a channel to open call setup.{" "}
        <Link to="/settings?section=shortcuts" className="text-primary hover:underline">
          Customize call shortcuts
        </Link>
      </p>
    </PageContainer>
  );
}
