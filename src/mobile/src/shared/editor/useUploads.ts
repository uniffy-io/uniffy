import { useCallback, useEffect, useRef, useState } from "react";
import { onlineManager } from "@tanstack/react-query";
import { OfflineError } from "@core/api/offline";
import { useAuth } from "@core/providers/AuthContext";
import { deletePickedFile } from "@core/storage/temporaryFiles";
import { filesApi } from "@shared/files/filesApi";
import type { PickedFile } from "@shared/files/pickFiles";
import { uploadAsset } from "@shared/files/uploadAsset";
import {
  entryFor,
  placeUploads,
  signUploads,
  type UploadEntry,
} from "@shared/editor/uploadEntries";
import { userFacingError } from "@shared/lib/userFacingError";
import {
  aroundPieces,
  sourceOf,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";
import { uploadSign } from "@shared/mentions/uploadSigns";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";

/** A text that changes under a typing hand loses keys, so an entry waits for this much silence. */
const TYPING_PAUSE_MS = 900;
/** A keyboard can take letters out and put them back right after. */
const GONE_MS = 1_000;
/** A key that was pressed before the field showed a sign or an entry takes it out again. */
const LATE_KEY_MS = 1_500;

export type FileUpload = PickedFile & {
  id: string;
  state: "waiting" | "running" | "failed";
  percent: number;
  /** Why it failed, for the person. */
  error?: string;
};

type Work = { file: PickedFile; controller: AbortController; fileId?: string };
type Change = (shown: ShownText, selection: TextSelection) => ShownEdit;

type Field = {
  contentType: ContentType;
  /** Undefined for an item that does not exist yet. */
  contentId: string | undefined;
  shown: ShownText;
  getShown: () => ShownText;
  getSelection: () => TextSelection;
  /** Shows a text without an edit. */
  merge: (next: ShownText, place: TextSelection) => void;
  /** For a change that no person makes, while a key may be on its way. */
  editByItself: (change: Change) => TextSelection;
  isComposing: () => boolean;
};

let count = 0;

/**
 * Uploads files into an open text. A sign keeps the place of each in the text of this phone, and
 * the entry takes it once the file is on the server and belongs to the item.
 */
export function useUploads({
  contentType,
  contentId,
  shown,
  getShown,
  getSelection,
  merge,
  editByItself,
  isComposing,
}: Field) {
  const { organizationId } = useAuth();
  const [uploads, setUploads] = useState<readonly FileUpload[]>([]);
  // Stays for as long as the page does, since a late key can bring a sign back.
  const [entries, setEntries] = useState<ReadonlyMap<string, UploadEntry>>(new Map());
  const works = useRef(new Map<string, Work>());
  const turn = useRef<Promise<void>>(Promise.resolve());
  const fileIds = useRef(new Map<string, string>());
  const mimeTypes = useRef(new Map<string, string>());
  // When the text got the sign or the entry of an upload.
  const placedAt = useRef(new Map<string, number>());
  const lostToKey = useRef(new Map<string, boolean>());

  const change = useCallback((id: string, next: Partial<FileUpload>) => {
    setUploads((all) => all.map((upload) => (upload.id === id ? { ...upload, ...next } : upload)));
  }, []);

  const drop = useCallback((id: string) => {
    const work = works.current.get(id);
    works.current.delete(id);
    placedAt.current.delete(id);
    if (work) {
      work.controller.abort();
      deletePickedFile(work.file.uri);
    }
    setUploads((all) => all.filter((upload) => upload.id !== id));
  }, []);

  useEffect(() => {
    const running = works.current;
    return () => {
      for (const { controller, file } of running.values()) {
        controller.abort();
        deletePickedFile(file.uri);
      }
      running.clear();
    };
  }, []);

  const attach = useCallback(
    (fileId: string, itemId: string) =>
      filesApi.attachFile({
        organizationId: organizationId ?? "",
        sourceFileId: fileId,
        contentType,
        contentId: itemId,
      }),
    [organizationId, contentType],
  );

  const run = useCallback(
    async (id: string) => {
      const work = works.current.get(id);
      if (!work || !organizationId) return;
      const { file, controller } = work;
      const { signal } = controller;
      change(id, { state: "running", percent: 0 });
      try {
        if (!onlineManager.isOnline()) throw new OfflineError();
        if (!work.fileId) {
          const { folderId } = await filesApi.getAttachmentsFolder({ organizationId });
          const done = await uploadAsset(
            organizationId,
            { uri: file.uri, filename: file.name, mimeType: file.mimeType, size: 0, folderId },
            (percent) => change(id, { percent }),
            signal,
          );
          work.fileId = done.file?.id;
        }
        const { fileId } = work;
        if (!fileId) throw new Error("The server did not name the file.");
        if (signal.aborted) return;
        fileIds.current.set(id, fileId);
        if (contentId) await attach(fileId, contentId);
        if (signal.aborted) return;
        const { name, mimeType } = file;
        setEntries((all) =>
          new Map(all).set(id, entryFor({ organizationId, fileId, name, mimeType })),
        );
      } catch (error) {
        if (signal.aborted) return;
        change(id, {
          state: "failed",
          error: userFacingError(error, "The file was not uploaded."),
        });
      }
    },
    [organizationId, contentId, attach, change],
  );

  /** One after another, so a slow line finishes the first files first. */
  const enqueue = useCallback(
    (id: string) => {
      turn.current = turn.current.then(() => run(id));
    },
    [run],
  );

  /** Keeps a place at the cursor for each upload. The source stays as it is, so nothing is sent. */
  const sign = useCallback(
    (files: readonly { id: string; mimeType: string }[]) => {
      const current = getShown();
      const { end } = aroundPieces(current, getSelection());
      const signed = signUploads(current, end, files);
      merge(signed.shown, signed.selection);
      for (const { id } of files) placedAt.current.set(id, Date.now());
    },
    [getShown, getSelection, merge],
  );

  const add = useCallback(
    (files: readonly PickedFile[]) => {
      const added = files.map((file): FileUpload => {
        const id = `upload${(count += 1)}`;
        works.current.set(id, { file, controller: new AbortController() });
        mimeTypes.current.set(id, file.mimeType);
        return { ...file, id, state: "waiting", percent: 0 };
      });
      setUploads((all) => [...all, ...added]);
      for (const { id } of added) enqueue(id);
      sign(added);
    },
    [sign, enqueue],
  );

  const retry = useCallback(
    (id: string) => {
      change(id, { state: "waiting", error: undefined });
      enqueue(id);
    },
    [change, enqueue],
  );

  /** Brings the text in line with what is uploaded and what was called off. */
  const settle = useCallback(() => {
    let placed: string[] = [];
    editByItself((text, selection) => {
      placed = [...entries.keys()].filter((id) => uploadSign(text, id));
      return placeUploads({ shown: text, selection }, entries, (id) => !works.current.has(id));
    });
    for (const id of entries.keys()) if (works.current.has(id)) drop(id);
    for (const id of placed) placedAt.current.set(id, Date.now());
  }, [editByItself, entries, drop]);

  const changedAt = useRef(0);
  useEffect(() => {
    changedAt.current = Date.now();
  }, [shown]);

  useEffect(() => {
    const open = shown.pieces.some(
      ({ upload }) => upload && (entries.has(upload) || !works.current.has(upload)),
    );
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const rest = Math.max(0, TYPING_PAUSE_MS - (Date.now() - changedAt.current));
      timer = setTimeout(() => (isComposing() ? wait() : settle()), rest);
    };
    wait();
    return () => clearTimeout(timer);
  }, [shown, entries, uploads, settle, isComposing]);

  // Whoever takes a sign out of the text does not want the file, unless a late key did it.
  useEffect(() => {
    const isInText = (id: string) => {
      if (uploadSign(shown, id)) return true;
      const fileId = entries.has(id) ? fileIds.current.get(id) : undefined;
      return fileId !== undefined && sourceOf(shown).includes(fileId);
    };
    const now = Date.now();
    for (const [id, at] of placedAt.current) {
      const isLate = now - at < LATE_KEY_MS;
      if (isInText(id)) lostToKey.current.delete(id);
      else if (!lostToKey.current.has(id)) lostToKey.current.set(id, isLate);
      if (!isLate && !works.current.has(id)) placedAt.current.delete(id);
    }
    if (lostToKey.current.size === 0) return;
    const timer = setTimeout(() => {
      const lost = [...lostToKey.current];
      lostToKey.current.clear();
      for (const [id, isLate] of lost) {
        if (isLate) sign([{ id, mimeType: mimeTypes.current.get(id) ?? "" }]);
        else drop(id);
      }
    }, GONE_MS);
    return () => clearTimeout(timer);
  }, [shown, uploads, entries, sign, drop]);

  /** Makes the files of a text part of the item that was made from it. */
  const attachTo = useCallback(
    (itemId: string, source: string) =>
      Promise.allSettled(
        [...fileIds.current.values()]
          .filter((fileId) => source.includes(fileId))
          .map((fileId) => attach(fileId, itemId)),
      ),
    [attach],
  );

  /** The files that were uploaded for this page, and the ones of an earlier page that go on here. */
  const uploadedFiles = useCallback(() => [...fileIds.current.values()], []);
  const adoptFiles = useCallback((ids: readonly string[]) => {
    for (const id of ids) fileIds.current.set(id, id);
  }, []);

  return { uploads, add, retry, cancel: drop, settle, attachTo, uploadedFiles, adoptFiles };
}
