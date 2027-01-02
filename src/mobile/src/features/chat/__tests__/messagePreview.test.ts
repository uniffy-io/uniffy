import { describe, expect, it } from "vitest";
import { messagePreview } from "@features/chat/messagePreview";

describe("messagePreview", () => {
  it("drops markup and keeps the words", () => {
    expect(messagePreview("### Релийз\n1. **Security** patch\n- [x] `migrate`")).toBe(
      "Релийз Security patch migrate",
    );
  });

  it("reads mentions, links and code blocks", () => {
    expect(
      messagePreview(
        "[[[Bob Smith|urn:uniffy:content:USER:1]]] see [docs](https://a.b)\n```bash\nls -la\n```",
      ),
    ).toBe("@Bob Smith see docs ls -la");
  });

  it("keeps the name of a person whose mention was cut", () => {
    expect(messagePreview("Питай [[[Bob Smith|urn:uniffy:content:USER:1")).toBe("Питай @Bob Smith");
  });

  it("leaves signs of a sentence alone", () => {
    expect(messagePreview("2 * 3 - 1 = 5")).toBe("2 * 3 - 1 = 5");
    expect(messagePreview("a == b or c == d")).toBe("a == b or c == d");
  });
});
