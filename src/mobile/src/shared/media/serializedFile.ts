import type { ContentRole } from "@uniffy/proto/common/v1/common_pb";
import type { File, PlaybackStatus, TranscodeStatus } from "@uniffy/proto/files/v1/files_pb";
import { fileExtension } from "@shared/lib/fileExtension";

export interface SerializedFileTag {
  id: string;
  name: string;
  color: string;
}

export interface SerializedFileMetadata {
  width?: number;
  height?: number;
  durationSeconds?: number;
  pageCount?: number;
  format?: string;
  colorMode?: string;
  bitrate?: number;
  sampleRate?: number;
  channels?: number;
  exif: Record<string, string>;
}

export interface SerializedFile {
  id: string;
  urn: string;
  filename: string;
  ext: string;
  mimeType: string;
  size: string;
  version: number;
  playbackStatus: PlaybackStatus;
  transcodeStatus: TranscodeStatus;
  description?: string;
  editedAt: string;
  createdAt: string;
  folderId?: string;
  ownerId: string;
  /** Missing when the server sent the file without its owner. */
  ownerInfo?: { id: string; name: string; email: string };
  userRole: ContentRole;
  tags: string[];
  tagObjects: SerializedFileTag[];
  metadata?: SerializedFileMetadata;
}

export function formatSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${i === 0 ? value : value.toFixed(1)} ${units[i]}`;
}

/** `mp4` for `clip.MP4`. */
export function extFromFilename(filename: string): string {
  return fileExtension(filename).slice(1).toLowerCase();
}

function tsToIso(ts?: { seconds: bigint; nanos: number }): string {
  if (!ts) return new Date(0).toISOString();
  return new Date(Number(ts.seconds) * 1000 + Math.floor(ts.nanos / 1e6)).toISOString();
}

export function fileToPlain(file: File): SerializedFile {
  const m = file.metadata;
  return {
    id: file.id,
    urn: file.urn,
    filename: file.filename,
    ext: extFromFilename(file.filename),
    mimeType: file.mimeType,
    size: formatSize(Number(file.sizeBytes)),
    version: file.version,
    playbackStatus: file.playbackStatus,
    transcodeStatus: file.transcodeStatus,
    description: file.description,
    editedAt: tsToIso(file.updatedAt),
    createdAt: tsToIso(file.createdAt),
    folderId: file.folderId,
    ownerId: file.ownerId,
    userRole: file.userRole,
    ownerInfo: file.ownerInfo
      ? { id: file.ownerInfo.id, name: file.ownerInfo.name, email: file.ownerInfo.email }
      : undefined,
    tags: file.tags.map((t) => t.name),
    tagObjects: file.tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
    metadata: m
      ? {
          width: m.width,
          height: m.height,
          durationSeconds: m.durationSeconds,
          pageCount: m.pageCount,
          format: m.format,
          colorMode: m.colorMode,
          bitrate: m.bitrate,
          sampleRate: m.sampleRate,
          channels: m.channels,
          exif: m.exif ?? {},
        }
      : undefined,
  };
}
