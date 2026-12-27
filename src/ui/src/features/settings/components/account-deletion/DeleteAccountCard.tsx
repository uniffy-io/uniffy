import { useState } from "react";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { Button } from "@/components/ui/button";
import { DeleteAccountDialog } from "@/features/settings/components/account-deletion/DeleteAccountDialog";

export function DeleteAccountCard({ email }: { email: string }) {
  const [open, setOpen] = useState(false);

  return (
    <SettingGroup>
      <SettingRow
        stackOnMobile
        title="Delete account"
        description="Erases your profile, your sign-in details and everything private to you. You see what happens before anything is deleted."
      >
        <Button
          variant="destructive"
          size="md"
          onClick={() => setOpen(true)}
          data-testid="delete-account-open"
        >
          Delete account
        </Button>
      </SettingRow>

      {open && <DeleteAccountDialog email={email} onClose={() => setOpen(false)} />}
    </SettingGroup>
  );
}
