import { useCallback, useState } from "react";
import { useAuth } from "@core/providers/AuthContext";
import type { UnsyncedEditsWording } from "@features/auth/unsyncedEdits";
import { confirmDiscardUnsyncedEdits } from "@features/auth/unsyncedEditsPrompt";

const SIGN_OUT_WORDING: UnsyncedEditsWording = {
  action: "Signing out",
  alternative: "sign out to delete them",
  discardLabel: "Discard and sign out",
};

type Auth = ReturnType<typeof useAuth>;

async function signOutWithPrompt(
  logout: Auth["logout"],
  organizationId: Auth["organizationId"],
  selectOrganization: Auth["selectOrganization"],
): Promise<boolean> {
  const result = await logout();
  if (result.status === "signed_out") return true;
  const discard = await confirmDiscardUnsyncedEdits({
    edits: result.edits,
    currentOrganizationId: organizationId,
    selectOrganization,
    wording: SIGN_OUT_WORDING,
  });
  if (!discard) return false;
  return (await logout({ discardUnsynced: true })).status === "signed_out";
}

/** Signs out, asking first when edits only this device holds would be deleted. The prompt names
 * the organizations that hold them and offers to switch to one, where they finish saving.
 * Resolves true once signed out. Checking can wait a few seconds for pending edits to save. */
export function useSignOut(): { signOut: () => Promise<boolean>; signingOut: boolean } {
  const { logout, organizationId, selectOrganization } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const signOut = useCallback(() => {
    setSigningOut(true);
    return signOutWithPrompt(logout, organizationId, selectOrganization).finally(() =>
      setSigningOut(false),
    );
  }, [logout, organizationId, selectOrganization]);
  return { signOut, signingOut };
}
