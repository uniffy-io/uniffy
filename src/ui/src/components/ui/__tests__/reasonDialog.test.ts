import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReasonDialog } from "@/components/ui/reason-dialog";

vi.mock("@/components/ui/modal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/modal")>()),
  Modal: ({ children }: { children: ReactNode }) =>
    createElement("div", { role: "dialog" }, children),
}));

const render = (maxLength?: number) =>
  renderToStaticMarkup(
    createElement(ReasonDialog, {
      isOpen: true,
      onClose: vi.fn(),
      onConfirm: vi.fn(),
      title: "Move Acme to its current price?",
      maxLength,
    }),
  );

describe("ReasonDialog", () => {
  it("caps the reason at the length the caller's server accepts", () => {
    expect(render(500)).toContain('maxLength="500"');
  });

  it("leaves the reason uncapped for callers without a limit", () => {
    expect(render()).not.toContain("maxLength");
  });
});
