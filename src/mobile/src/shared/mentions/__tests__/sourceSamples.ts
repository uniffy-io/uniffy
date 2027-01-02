/** One of each thing that an editor shows under another name than it is stored. */
export const SAMPLE = `Two tags [[[tag|policy]]] and [[[tag|compliance]]].

Two notes of one name [[[Notes|urn:uniffy:content:NOTE:ID-1]]] and [[[Notes|urn:uniffy:content:NOTE:ID-2]]].

Plain text @Bob Smith is not a mention, [[[Bob Smith|urn:uniffy:content:USER:ID-3]]] is one. Mail info@Notes.com stays text.

A label with money [[[Deal $& $1 $$|urn:uniffy:content:NOTE:ID-4]]].

Code \`[[[tag|inside code]]]\` stays.

| a | b |
| --- | --- |
| [[[Bob Smith\\|urn:uniffy:content:USER:ID-3]]] | [[[Bob Smith|urn:uniffy:content:USER:ID-3]]] |

[[[video|/api/media/ORG/FILE-1|first clip.mp4]]]

[[[video|/api/media/ORG/FILE-2|second clip.mp4]]]

[[[audio|/api/media/ORG/FILE-3|tone one.mp3]]]

[[[audio|/api/media/ORG/FILE-4|tone two.mp3]]]

[[[toc|min=1|max=3|style=flat|bullets=disc]]]
`;

const PARTS = [
  "[[[tag|policy]]]",
  "[[[Notes|urn:uniffy:content:NOTE:ID-1]]]",
  "[[[Notes|urn:uniffy:content:NOTE:ID-2]]]",
  "[[[Bob Smith\\|urn:uniffy:content:USER:ID-3]]]",
  "[[[video|/api/media/ORG/FILE-1|lecture [part 1].mp4]]]",
  "[[[toc]]]",
  '<mark data-color="#60a5fa" style="background-color: rgba(96,165,250,0.35)">',
  "</mark>",
  "@Notes",
  "@Bob Smith",
  "#policy",
  "`[[[tag|in code]]]`",
  "```\n[[[tag|in a block]]]\n```",
  "\r\n",
  "\n",
  "\n\n",
  "`",
  "[[[",
  "]]]",
  "|",
  "\\",
  " ",
  "@",
  "s",
  "a word",
  "**",
  "| ",
  "💡",
];

/** Seeded, so a failing case replays letter for letter. */
export function seeded(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

export function randomSource(rand: (below: number) => number, parts: number): string {
  return Array.from({ length: rand(parts) }, () => PARTS[rand(PARTS.length)]).join("");
}

/** `source` with one place changed by somebody who sees all of it, as the web editor does. */
export function editedSource(rand: (below: number) => number, source: string): string {
  const start = rand(source.length + 1);
  const end = Math.min(source.length, start + rand(3) * rand(20));
  return source.slice(0, start) + (rand(3) ? PARTS[rand(PARTS.length)] : "") + source.slice(end);
}
