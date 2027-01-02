import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useAuth } from "@core/providers/AuthContext";

export type ReferenceItem = { label: string; urn: string };

type UniffyContextType = {
  referencePickerOpen: boolean;
  /** What the open picker searches first. */
  referencePickerScope: "all" | "files";
  openReferencePicker: () => void;
  openFilePicker: () => void;
  closeReferencePicker: () => void;
  /** Picked and not yet taken by the editor that has the focus. */
  pendingReference: ReferenceItem | null;
  insertReference: (item: ReferenceItem) => void;
  clearPendingReference: () => void;
};

const UniffyContext = createContext<UniffyContextType | null>(null);

export function UniffyProvider({ children }: { children: React.ReactNode }) {
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [referencePickerScope, setReferencePickerScope] = useState<"all" | "files">("all");
  const [pendingReference, setPendingReference] = useState<ReferenceItem | null>(null);

  // The open picker and a picked reference name content of one organization, so neither carries
  // into another one or past sign-out.
  const { organizationId } = useAuth();
  const [stateOrganizationId, setStateOrganizationId] = useState(organizationId);
  if (stateOrganizationId !== organizationId) {
    setStateOrganizationId(organizationId);
    setReferencePickerOpen(false);
    setPendingReference(null);
  }

  const openReferencePicker = useCallback(() => {
    setReferencePickerScope("all");
    setReferencePickerOpen(true);
  }, []);
  const openFilePicker = useCallback(() => {
    setReferencePickerScope("files");
    setReferencePickerOpen(true);
  }, []);
  const closeReferencePicker = useCallback(() => setReferencePickerOpen(false), []);
  const insertReference = useCallback((item: ReferenceItem) => setPendingReference(item), []);
  const clearPendingReference = useCallback(() => setPendingReference(null), []);

  const value = useMemo(
    () => ({
      referencePickerOpen,
      referencePickerScope,
      openReferencePicker,
      openFilePicker,
      closeReferencePicker,
      pendingReference,
      insertReference,
      clearPendingReference,
    }),
    [
      referencePickerOpen,
      referencePickerScope,
      openReferencePicker,
      openFilePicker,
      closeReferencePicker,
      pendingReference,
      insertReference,
      clearPendingReference,
    ],
  );

  return <UniffyContext.Provider value={value}>{children}</UniffyContext.Provider>;
}

export function useUniffy() {
  const ctx = useContext(UniffyContext);
  if (!ctx) throw new Error("useUniffy must be used within UniffyProvider");
  return ctx;
}
