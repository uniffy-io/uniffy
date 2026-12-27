import { useAppSelector } from "@/app/hooks";
import { useAvatarActions } from "@/features/settings/hooks/useAvatarActions";
import { getInitials } from "@/components/subject/utils";
import { StatusPill } from "@/components/ui/status-pill";
import { SettingGroup, SettingRow, SettingGroupSkeleton } from "@/components/ui/settings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { AvatarUpload } from "@/components/ui/avatar-upload";
import { Card } from "@/components/ui/card";
import { avatarUrlAtVariant } from "@/shared/utils/fileUrls";
import { DeleteAccountCard } from "@/features/settings/components/account-deletion/DeleteAccountCard";
import { ProfileFieldsSection } from "@/features/settings/components/ProfileFieldsSection";

export function AccountSection() {
  const { user } = useAppSelector((state) => state.auth);
  const { uploadAvatar, deleteAvatar } = useAvatarActions();

  if (!user) {
    return (
      <PageContainer>
        <PageHeader title="Account" />
        <SettingGroupSkeleton />
      </PageContainer>
    );
  }

  const displayInitials = user.fullName
    ? getInitials(user.fullName)
    : (user.username || "??").slice(0, 2).toUpperCase();

  return (
    <PageContainer>
      <PageHeader title="Account" />

      <PageSection title="Avatar">
        <Card tone="surface" className="p-4 md:p-5">
          <AvatarUpload
            imageUrl={user.avatarUrl ? avatarUrlAtVariant(user.avatarUrl, "lg") : undefined}
            fallback={displayInitials}
            onUpload={uploadAvatar}
            onDelete={deleteAvatar}
          />
        </Card>
      </PageSection>

      <PageSection title="Account information">
        <SettingGroup>
          <SettingRow title="Full name">
            <span className="text-sm text-foreground font-medium">
              {user.fullName || "Not set"}
            </span>
          </SettingRow>
          <SettingRow title="Username">
            <span className="text-sm text-foreground font-medium">{user.username}</span>
          </SettingRow>
          <SettingRow title="Email">
            <span className="text-sm text-foreground font-medium">{user.email}</span>
          </SettingRow>
        </SettingGroup>
      </PageSection>

      <ProfileFieldsSection />

      <PageSection title="Status">
        <SettingGroup>
          <SettingRow title="Email status">
            <span>
              {user.emailVerified ? (
                <StatusPill tone="success">Verified</StatusPill>
              ) : (
                <StatusPill tone="warning">Unverified</StatusPill>
              )}
            </span>
          </SettingRow>
          <SettingRow title="Account status">
            <span>
              {user.isActive ? (
                <StatusPill tone="success">Active</StatusPill>
              ) : (
                <StatusPill tone="danger">Inactive</StatusPill>
              )}
            </span>
          </SettingRow>
          {user.isSystemAdmin && (
            <SettingRow title="Role">
              <StatusPill tone="default">System Admin</StatusPill>
            </SettingRow>
          )}
        </SettingGroup>
      </PageSection>

      <PageSection title="Danger zone">
        <DeleteAccountCard email={user.email} />
      </PageSection>
    </PageContainer>
  );
}
