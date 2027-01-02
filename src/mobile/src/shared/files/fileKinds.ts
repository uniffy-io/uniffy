import {
  File,
  FileAudio,
  FileCode,
  FileCsv,
  FileDoc,
  FileImage,
  FileMd,
  FilePdf,
  FilePpt,
  FileText,
  FileVideo,
  FileXls,
  FileZip,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { FILE_COLORS } from "@theme/theme";

type FileKind = { label: string; icon: PhosphorIcon };

const KINDS = {
  archive: { label: "Archive", icon: FileZip },
  audio: { label: "Audio", icon: FileAudio },
  code: { label: "Code", icon: FileCode },
  document: { label: "Document", icon: FileDoc },
  image: { label: "Image", icon: FileImage },
  markdown: { label: "Markdown", icon: FileMd },
  pdf: { label: "PDF", icon: FilePdf },
  presentation: { label: "Presentation", icon: FilePpt },
  spreadsheet: { label: "Spreadsheet", icon: FileXls },
  table: { label: "Table", icon: FileCsv },
  text: { label: "Text", icon: FileText },
  video: { label: "Video", icon: FileVideo },
} satisfies Record<string, FileKind>;

const EXTENSIONS: Record<keyof typeof KINDS, string> = {
  archive: "zip rar 7z gz tar bz2",
  audio: "mp3 wav m4a ogg flac aac",
  code: "js jsx ts tsx py go rs java kt c cc cpp h hpp cs rb php sh bash sql css scss html xml json yaml yml toml ini",
  document: "doc docx odt rtf pages",
  image: "png jpg jpeg gif webp bmp tiff svg heic",
  markdown: "md markdown",
  pdf: "pdf",
  presentation: "ppt pptx odp key",
  spreadsheet: "xls xlsx ods numbers",
  table: "csv tsv",
  text: "txt log",
  video: "mp4 mov webm mkv avi mpeg",
};

const KIND_OF_EXTENSION = new Map(
  Object.entries(EXTENSIONS).flatMap(([kind, list]) =>
    list.split(" ").map((ext) => [ext, KINDS[kind as keyof typeof KINDS]] as const),
  ),
);

const OTHER: FileKind = { label: "File", icon: File };

/** Name and icon of a file type, from its extension and otherwise from its media type. */
export function fileKind(ext: string, mimeType = ""): FileKind {
  const byExtension = KIND_OF_EXTENSION.get(ext.toLowerCase());
  if (byExtension) return byExtension;
  const media = mimeType.split("/")[0];
  if (media === "image" || media === "audio" || media === "video" || media === "text") {
    return KINDS[media];
  }
  return OTHER;
}

/** Color of a file type. Most have none and stay neutral. */
export function fileColor(ext: string): string | undefined {
  return ext === "default" ? undefined : FILE_COLORS[ext.toLowerCase()];
}
