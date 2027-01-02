import { describe, expect, it, vi } from "vitest";
import { mediaFacts, typeName } from "@features/files/fileFacts";

vi.mock("phosphor-react-native", () => ({
  File: null,
  FileAudio: null,
  FileCode: null,
  FileCsv: null,
  FileDoc: null,
  FileImage: null,
  FileMd: null,
  FilePdf: null,
  FilePpt: null,
  FileText: null,
  FileVideo: null,
  FileXls: null,
  FileZip: null,
}));

describe("typeName", () => {
  it.each([
    ["png", "image/png", "PNG image"],
    ["pdf", "application/pdf", "PDF"],
    ["md", "text/markdown", "Markdown"],
    ["bin", "application/octet-stream", "BIN file"],
    ["", "application/octet-stream", "File"],
  ])("names .%s", (ext, mimeType, name) => {
    expect(typeName(ext, mimeType)).toBe(name);
  });
});

describe("mediaFacts", () => {
  it("lists only what the server measured", () => {
    expect(mediaFacts(undefined)).toEqual([]);
    expect(mediaFacts({ exif: {}, width: 1600, height: 1000 })).toEqual([
      { label: "Dimensions", value: "1600 × 1000" },
    ]);
  });

  it("leaves out what only a machine reads", () => {
    const metadata = {
      exif: {},
      durationSeconds: 65,
      format: "MP3",
      bitrate: 128_400,
      channels: 2,
    };
    expect(mediaFacts(metadata)).toEqual([{ label: "Length", value: "1:05" }]);
  });
});
