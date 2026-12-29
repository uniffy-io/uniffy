import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { describe, expect, it, vi } from "vitest";
import { SUBJECT_TYPE, type Subject } from "@/components/subject/types";
import { NewOwnerField } from "@/features/admin/components/organization/NewOwnerField";
import { authReducer } from "@/features/auth/store/authSlice";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));
vi.mock("@/components/subject/SubjectAvatar", () => ({
  SubjectAvatar: () => null,
  SubjectAvatarById: () => null,
}));

vi.mock("@/components/subject/hooks/useSubjectResolver", () => ({
  useSubjectResolver: () => ({ subjects: [] }),
}));

const ANA: Subject = { id: "user-2", type: SUBJECT_TYPE.USER, name: "Ana", email: "ana@acme.test" };

function field(selected: Subject | null, renderSearch?: (inputId: string) => ReactNode): string {
  const store = configureStore({
    reducer: combineReducers({ auth: authReducer }),
  });
  return renderToStaticMarkup(
    createElement(Provider, {
      store,
      children: createElement(NewOwnerField, {
        selected,
        onPick: () => undefined,
        excludeIds: [],
        renderSearch,
      }),
    }),
  );
}

describe("NewOwnerField", () => {
  it("labels the field that opens the picker", () => {
    const html = field(null);
    const id = html.match(/<label for="([^"]+)"[^>]*>New owner/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<button id="${id}"`);
  });

  it("hands the labelled id to a search of the caller's own", () => {
    const html = field(null, (inputId) => createElement("input", { id: inputId }));
    const id = html.match(/<label for="([^"]+)"/)?.[1];
    expect(html).toContain(`<input id="${id}"/>`);
  });

  it("names the group that shows the choice once a person is picked", () => {
    const html = field(ANA);
    const id = html.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(html).toContain(`<p id="${id}"`);
    expect(html).not.toContain("<label");
  });
});
