import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DeleteAccountDialog } from "@/features/settings/components/account-deletion/DeleteAccountDialog";

export function DeleteAccountCard({ email }: { email: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Card tone="surface" className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center md:p-6">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-foreground">Delete account</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Erases your profile, your sign-in details and everything private to you. You see what
          happens before anything is deleted.
        </p>
      </div>
      <Button
        variant="destructive"
        size="md"
        className="shrink-0"
        onClick={() => setOpen(true)}
        data-testid="delete-account-open"
      >
        Delete account
      </Button>

      {open && <DeleteAccountDialog email={email} onClose={() => setOpen(false)} />}
    </Card>
  );
}
