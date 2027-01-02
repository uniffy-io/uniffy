import { expect, it } from "vitest";
import type { MentionState } from "@shared/mentions/mentionState";
import {
  lookedUpUrns,
  mentionsAsWords,
  mentionsIn,
  quotedWords,
  withLiveNames,
} from "@shared/mentions/mentionText";

const NOTE = "urn:uniffy:content:NOTE:n1";
const BOB = "urn:uniffy:content:USER:u1";
const HERE = "urn:uniffy:broadcast:here";

const states: Record<string, MentionState> = {
  [NOTE]: { availability: "deleted" },
  [BOB]: { availability: "available", title: "Bob [Smith]" },
};

it("puts the names of now into a text and hides the one of a deleted item", () => {
  const text = `[[[Bob|${BOB}]]] read [[[Plan|${NOTE}]]], [[[tag|policy]]]`;
  const live = withLiveNames(text, (urn) => states[urn]);
  expect(live).toBe(`[[[Bob Smith|${BOB}]]] read [[[Deleted note|${NOTE}]]], [[[tag|policy]]]`);
  expect(mentionsAsWords(live)).toBe("@Bob Smith read Deleted note, #policy");
});

it("finds every reference once, also in a cell of a table", () => {
  const text = `| [[[Plan\\|${NOTE}]]] | [[[Plan|${NOTE}]]] | [[[@here|${HERE}]]] |`;
  expect(mentionsIn(text)).toEqual([
    { urn: NOTE, label: "Plan" },
    { urn: HERE, label: "@here" },
  ]);
  expect(lookedUpUrns(text)).toEqual([NOTE]);
  expect(mentionsAsWords(`[[[@here|${HERE}]]] go`)).toBe("@here go");
});

it("keeps of a cut mention only the name of a person", () => {
  expect(mentionsAsWords("Ask [[[Bob|urn:uniffy:content:USER:u")).toBe("Ask @Bob");
  expect(mentionsAsWords("See [[[Secret pl")).toBe("See ...");
  expect(mentionsAsWords("See [[[Plan|urn:uniffy:content:NOTE:n1]]")).toBe("See ...");
});

it("names in a quote only what its reader may open", () => {
  const text = `[[[Bob|${BOB}]]], [[[@here|${HERE}]]]:\n read [[[Secret plan|${NOTE}]]].`;
  const withNote = (note: MentionState | undefined) =>
    quotedWords(text, (urn) => (urn === NOTE ? note : states[urn]));
  expect(withNote({ availability: "available", title: "Plan" })).toBe(
    "@Bob [Smith], @here: read Plan.",
  );
  expect(withNote({ availability: "deleted" })).toBe("@Bob [Smith], @here: read Deleted note.");
  expect(withNote({ availability: "restricted" })).toBe("@Bob [Smith], @here: read Private note.");
  expect(withNote({ availability: "unavailable" })).toBe("@Bob [Smith], @here: read ....");
  expect(withNote(undefined)).not.toContain("Secret");
});
