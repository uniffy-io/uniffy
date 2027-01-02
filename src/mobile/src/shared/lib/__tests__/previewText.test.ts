import { describe, expect, it } from "vitest";
import { previewText } from "@shared/lib/previewText";

describe("previewText", () => {
  it("drops marks, also those that lost their end", () => {
    expect(previewText("**Release train cut** work for 3.0. **Build it o")).toBe(
      "Release train cut work for 3.0. Build it o",
    );
  });

  it("starts with the first sentence and skips headings and tables", () => {
    const table = "| Role | Name |\n|---|:---:|\n| Primary | Violet |";
    expect(previewText(`## Colour\n${table}\n\nViolet leads.\n\n### Type\nInter.`)).toBe(
      "Violet leads. Inter.",
    );
    expect(previewText(`## Colour\n${table}`)).toBe("");
  });

  it("keeps the words of a text that is one line already", () => {
    expect(previewText("## Goals Ship the beta")).toBe("Goals Ship the beta");
  });

  it("names a mention, and keeps nothing of one that is cut open", () => {
    expect(previewText("Ask [[[Eve|urn:uniffy:content:USER:1]]] or [[[Bo")).toBe("Ask @Eve or ...");
  });

  it("drops check boxes and list marks", () => {
    expect(previewText("- [ ] Pack bags\n- [x] Book room")).toBe("Pack bags Book room");
  });

  it("does not repeat the title", () => {
    expect(previewText("# Voice and Tone\n\nPlain, warm.", "Voice and Tone")).toBe("Plain, warm.");
    expect(previewText("Voice and Tone", "Voice and Tone")).toBe("");
  });

  it("keeps a longer word that starts like the title", () => {
    expect(previewText("Releases are weekly", "Release")).toBe("Releases are weekly");
  });

  it("keeps the title where the sentence goes on", () => {
    expect(previewText("**Release train cut** work for 3.0.", "Release train cut")).toBe(
      "Release train cut work for 3.0.",
    );
    expect(previewText("План Срещи и срокове", "План")).toBe("Срещи и срокове");
  });

  it("keeps Bulgarian text", () => {
    expect(previewText("## План\n**Среща** в 10:00", "План")).toBe("Среща в 10:00");
  });
});
