import { describe, expect, it } from "vitest";
import { noteIdOfRecordKey, noteRecordKey } from "@/features/notes/store/noteRecords";

describe("note record keys", () => {
  it.each(["01a28484-70f0-7653-bdef-f77a26224562", "__proto__", "constructor"])(
    "prefixes %s and reads it back",
    (noteId) => {
      const key = noteRecordKey(noteId);
      expect(key).not.toBe(noteId);
      expect(noteIdOfRecordKey(key)).toBe(noteId);
    },
  );
});
