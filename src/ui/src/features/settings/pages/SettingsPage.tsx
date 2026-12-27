import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import {
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "@/features/settings/config/settingsSections";
import { SettingsLayout } from "@/features/settings/components/SettingsLayout";
import { AppearanceSection } from "@/features/settings/components/AppearanceSection";
import { KeyboardShortcutsSection } from "@/features/settings/components/KeyboardShortcutsSection";
import { NotificationsSection } from "@/features/settings/components/NotificationsSection";
import { AccountSection } from "@/features/settings/components/AccountSection";
import { SecuritySection } from "@/features/settings/components/SecuritySection";
import { AgentsSection } from "@/features/settings/components/AgentsSection";
import { OrganizationMembershipSection } from "@/features/settings/components/OrganizationMembershipSection";
import { CallsSection } from "@/features/calls/components/CallsSection";
import { useSettings } from "@/features/settings/hooks/useSettings";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

export function SettingsPage() {
  useDocumentTitle("Settings");
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get("section");
  const activeSection: SettingsSection =
    SETTINGS_SECTIONS.find((section) => section.id === sectionParam)?.id ?? "appearance";
  const { initializeSettings, initialized, loading, error, dismissError } = useSettings();

  const handleSectionChange = (section: SettingsSection) => {
    setSearchParams({ section });
  };

  useEffect(() => {
    if (!initialized) {
      initializeSettings();
    }
  }, [initialized, initializeSettings]);

  if (loading && !initialized) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-muted-foreground">Loading settings...</p>
        </div>
      </div>
    );
  }

  const renderContent = () => {
    switch (activeSection) {
      case "appearance":
        return <AppearanceSection />;
      case "calls":
        return <CallsSection />;
      case "shortcuts":
        return <KeyboardShortcutsSection />;
      case "notifications":
        return <NotificationsSection />;
      case "profile":
        return <AccountSection />;
      case "security":
        return <SecuritySection />;
      case "agents":
        return <AgentsSection />;
      case "organization":
        return <OrganizationMembershipSection />;
      default:
        return null;
    }
  };

  return (
    <>
      {error && (
        <div className="mb-6">
          <Notice
            tone="danger"
            action={
              <Button variant="outline" size="sm" onClick={dismissError}>
                Dismiss
              </Button>
            }
          >
            {error}
          </Notice>
        </div>
      )}

      <SettingsLayout activeSection={activeSection} onSectionChange={handleSectionChange}>
        {renderContent()}
      </SettingsLayout>
    </>
  );
}
