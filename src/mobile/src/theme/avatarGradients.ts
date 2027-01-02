type Gradient = readonly [start: string, end: string];

// Brand violet to pink, the same pairs as on the web, so a person looks the same in both apps.
const PEOPLE: readonly Gradient[] = [
  ["#694aff", "#fd7eea"],
  ["#fd7eea", "#694aff"],
  ["#694aff", "#b364f4"],
  ["#b364f4", "#fd7eea"],
  ["#543bcc", "#d871ef"],
  ["#8e57fa", "#fd7eea"],
  ["#694aff", "#d871ef"],
  ["#8e57fa", "#b364f4"],
];

// Darker, so an agent can be told apart from a person.
const AGENTS: readonly Gradient[] = [
  ["#4a34b3", "#b158a4"],
  ["#b158a4", "#4a34b3"],
  ["#4a34b3", "#7d46ab"],
  ["#7d46ab", "#b158a4"],
  ["#3a298c", "#8c499b"],
  ["#5d43d6", "#b158a4"],
  ["#4a34b3", "#8c499b"],
  ["#5d43d6", "#7d46ab"],
];

function hashName(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function avatarGradient(name: string, isAgent: boolean): Gradient {
  const pairs = isAgent ? AGENTS : PEOPLE;
  return pairs[hashName(name) % pairs.length];
}
