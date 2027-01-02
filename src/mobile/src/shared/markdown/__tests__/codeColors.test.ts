import { describe, expect, it } from "vitest";
import { colorCode, languageName } from "@shared/markdown/codeColors";

const hueIn = (code: string, language: string, word: string) =>
  colorCode(code, language)?.find(({ text }) => text.includes(word))?.hue;

describe("colorCode", () => {
  it("keeps every letter of the code", () => {
    const samples: [string, string][] = [
      ["ts", "const a: string = `x ${b + 1} y`; // done\n\treturn /a+/g;"],
      ["html", '<p class="a">x</p>\n<script>let a = 1;</script>\n<style>p { color: red }</style>'],
      ["python", '@wraps\ndef f(a):\n    """Doc."""\n    return f"{a!r}"\n'],
      ["sql", "SELECT * FROM notes WHERE id = 'x';"],
      ["json", '{ "a": [1, true, null] }'],
      ["js", "const open = 'never closed\nnext"],
    ];
    for (const [language, code] of samples) {
      expect(
        colorCode(code, language)
          ?.map(({ text }) => text)
          .join(""),
      ).toBe(code);
    }
  });

  it("gives words the color of their kind", () => {
    const code = 'const total = 42; // sum\nconst name = "x";';
    expect(hueIn(code, "ts", "const")).toBe("group");
    expect(hueIn(code, "ts", "42")).toBe("orange");
    expect(hueIn(code, "ts", "// sum")).toBe("textDim");
    expect(hueIn(code, "ts", '"x"')).toBe("green");
    expect(hueIn("<script>let a = 1;</script>", "html", "let")).toBe("group");
  });

  it("does not paint code inside of a string as a string", () => {
    expect(hueIn("`a ${total} b`", "js", "total")).toBeNull();
  });

  it("leaves code alone that it does not know", () => {
    expect(colorCode("a b", "")).toBeNull();
    expect(colorCode("a b", "klingon")).toBeNull();
    expect(colorCode("a ".repeat(20_000), "ts")).toBeNull();
  });

  it("starts the same while more of the code arrives", () => {
    const code = 'def add(a, b):\n    """Adds."""\n    return a + b\n\nprint(add(1, 2))\n';
    const lines = code.split("\n");
    const whole = colorCode(code, "python") ?? [];
    for (let end = 3; end < lines.length; end++) {
      const part = colorCode(lines.slice(0, end).join("\n"), "python") ?? [];
      expect(whole.slice(0, part.length - 1)).toEqual(part.slice(0, -1));
    }
  });
});

describe("languageName", () => {
  it("names a language as people do", () => {
    expect(["ts", "py", "html", "xml", "sh", "yml", "toml", "c++"].map(languageName)).toEqual([
      "TypeScript",
      "Python",
      "HTML",
      "XML",
      "Bash",
      "YAML",
      "TOML",
      "C++",
    ]);
  });

  it("keeps an unknown one as it is written, without its settings", () => {
    expect(languageName("klingon")).toBe("klingon");
    expect(languageName("ts {1,3}")).toBe("TypeScript");
    expect(languageName("  ")).toBeNull();
  });
});
