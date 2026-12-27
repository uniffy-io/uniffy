import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import { friendlyErrorMessage } from "@/config";
import { filesApi } from "@/features/files/api/filesApi";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingRow, SettingGroupSkeleton } from "@/components/ui/settings";
import { PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";

const MIN_KEEP_VERSIONS = 1;
const MAX_KEEP_VERSIONS = 100;

export function VersionRetentionSection() {
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);

  const [keepVersions, setKeepVersions] = useState<number | null>(null);
  const [savedValue, setSavedValue] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await filesApi.getOrgFileVersionPolicy({ organizationId });
      const value = response.policy?.keepVersions ?? null;
      setKeepVersions(value);
      setSavedValue(value);
    } catch (err) {
      setError(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not load version retention",
      );
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; reload raises the loading flag before awaiting the API
    void reload();
  }, [reload]);

  const save = async () => {
    if (!organizationId || keepVersions === null || saving) return;
    setSaving(true);
    try {
      const response = await filesApi.updateOrgFileVersionPolicy({
        organizationId,
        keepVersions,
      });
      const value = response.policy?.keepVersions ?? keepVersions;
      setKeepVersions(value);
      setSavedValue(value);
      toast.success("Version retention saved");
    } catch (err) {
      toast.error(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not save version retention",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageSection title="Version retention">
      {error ? (
        <Notice tone="danger">{error}</Notice>
      ) : loading && keepVersions === null ? (
        <SettingGroupSkeleton rows={1} />
      ) : (
        <SettingGroup>
          <SettingRow
            stackOnMobile
            title="Versions to keep per file"
            description="Saving a new version permanently deletes older ones beyond this limit."
          >
            <div className="flex items-center gap-2">
              <NumberInput
                value={keepVersions ?? ""}
                min={MIN_KEEP_VERSIONS}
                max={MAX_KEEP_VERSIONS}
                disabled={saving}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isNaN(parsed)) return;
                  setKeepVersions(
                    Math.min(MAX_KEEP_VERSIONS, Math.max(MIN_KEEP_VERSIONS, Math.round(parsed))),
                  );
                }}
                className="w-28"
                aria-label="Versions to keep per file"
              />
              <Button
                size="md"
                onClick={() => void save()}
                loading={saving}
                disabled={keepVersions === null || keepVersions === savedValue}
              >
                Save
              </Button>
            </div>
          </SettingRow>
        </SettingGroup>
      )}
    </PageSection>
  );
}
