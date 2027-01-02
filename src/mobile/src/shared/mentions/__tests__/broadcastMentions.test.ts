import { describe, expect, it } from "vitest";
import { broadcastMentionsIn } from "@shared/mentions/broadcastMentions";
import { referencesIn } from "@shared/mentions/pieces";

const HERE = "[[[here|urn:uniffy:broadcast:here]]]";
const BOB = "[[[Bob|urn:uniffy:content:USER:1]]]";

describe("broadcastMentionsIn", () => {
  it("finds each kind once", () => {
    expect(broadcastMentionsIn(`${HERE} and ${HERE}, ${BOB}`)).toEqual(["here"]);
    expect(broadcastMentionsIn("| [[[channel\\|urn:uniffy:broadcast:channel]]] |")).toEqual([
      "channel",
    ]);
  });

  it("leaves out what stands in code", () => {
    expect(broadcastMentionsIn(`\`${HERE}\``)).toEqual([]);
  });
});

describe("referencesIn", () => {
  it("tells where a mention stands and what it names", () => {
    const source = `so ${BOB} [[[tag|policy]]]`;
    const [bob, ...rest] = referencesIn(source);
    expect(rest).toEqual([]);
    expect(source.slice(bob.start, bob.end)).toBe(BOB);
    expect(bob).toMatchObject({ label: "Bob", urn: "urn:uniffy:content:USER:1" });
  });
});
