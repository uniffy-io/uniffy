/** A part of a formula in plain letters. Names of values are slanted, as in print. */
export type FormulaWord = { text: string; slanted: boolean };

const SYMBOLS: Readonly<Record<string, string>> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  forall: "∀",
  exists: "∃",
  nexists: "∄",
  neg: "¬",
  lnot: "¬",
  emptyset: "∅",
  varnothing: "∅",
  hbar: "ℏ",
  ell: "ℓ",
  Re: "ℜ",
  Im: "ℑ",
  aleph: "ℵ",
  angle: "∠",
  triangle: "△",
  degree: "°",
  prime: "′",
  dots: "…",
  ldots: "…",
  cdots: "⋯",
  dotsc: "…",
  dotsb: "⋯",
  vdots: "⋮",
  ddots: "⋱",
  sum: "∑",
  prod: "∏",
  coprod: "∐",
  int: "∫",
  iint: "∬",
  iiint: "∭",
  oint: "∮",
  bigcup: "⋃",
  bigcap: "⋂",
  langle: "⟨",
  rangle: "⟩",
  lfloor: "⌊",
  rfloor: "⌋",
  lceil: "⌈",
  rceil: "⌉",
  lbrace: "{",
  rbrace: "}",
  lbrack: "[",
  rbrack: "]",
  lvert: "|",
  rvert: "|",
  lVert: "‖",
  rVert: "‖",
  vert: "|",
  Vert: "‖",
  "|": "‖",
  "{": "{",
  "}": "}",
  "%": "%",
  $: "$",
  "#": "#",
  "&": "&",
  _: "_",
  backslash: "\\",
};

/** Signs between two values, with a space on both sides. */
const RELATIONS: Readonly<Record<string, string>> = {
  le: "≤",
  leq: "≤",
  leqslant: "≤",
  ge: "≥",
  geq: "≥",
  geqslant: "≥",
  ne: "≠",
  neq: "≠",
  ll: "≪",
  gg: "≫",
  lt: "<",
  gt: ">",
  approx: "≈",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  equiv: "≡",
  propto: "∝",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  setminus: "∖",
  land: "∧",
  wedge: "∧",
  lor: "∨",
  vee: "∨",
  oplus: "⊕",
  otimes: "⊗",
  perp: "⊥",
  parallel: "∥",
  mid: "∣",
  to: "→",
  rightarrow: "→",
  longrightarrow: "⟶",
  leftarrow: "←",
  gets: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  implies: "⇒",
  Leftarrow: "⇐",
  impliedby: "⇐",
  Leftrightarrow: "⇔",
  iff: "⇔",
  mapsto: "↦",
  uparrow: "↑",
  downarrow: "↓",
  coloneqq: "≔",
  times: "×",
  div: "÷",
  pm: "±",
  mp: "∓",
  cdot: "·",
  ast: "∗",
  star: "⋆",
  circ: "∘",
  bullet: "∙",
};

const FUNCTIONS = new Set(
  (
    "arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom inf ker lg lim liminf " +
    "limsup ln log max min Pr sec sin sinh sup tan tanh"
  ).split(" "),
);

const UPRIGHT = new Set(["text", "mathrm", "operatorname", "textrm", "textnormal", "mbox"]);
const LETTERS = new Set(["mathbf", "mathit", "mathsf", "mathtt", "mathcal", "boldsymbol", "bm"]);
const DOUBLE: Readonly<Record<string, string>> = {
  C: "ℂ",
  E: "𝔼",
  F: "𝔽",
  H: "ℍ",
  N: "ℕ",
  P: "ℙ",
  Q: "ℚ",
  R: "ℝ",
  Z: "ℤ",
};
const ACCENTS: Readonly<Record<string, string>> = {
  hat: "\u0302",
  widehat: "\u0302",
  bar: "\u0304",
  overline: "\u0305",
  tilde: "\u0303",
  widetilde: "\u0303",
  dot: "\u0307",
  ddot: "\u0308",
  vec: "\u20d7",
};
const SIZES = /^(?:!|left|right|[bB]igg?[lrm]?|displaystyle|textstyle|limits|nolimits|quad|qquad)$/;
const SPACES = new Set([",", ":", ";", " ", "quad", "qquad"]);

const scripts = (plain: string, raised: string) => {
  const letters = [...raised];
  return new Map([...plain].map((letter, i) => [letter, letters[i]]));
};
const ABOVE = scripts(
  "0123456789+−=()abcdefghijklmnoprstuvwxyzABDEGHIJKLMNOPRTUVW∘′βγδθϕχ",
  "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻᴬᴮᴰᴱᴳᴴᴵᴶᴷᴸᴹᴺᴼᴾᴿᵀᵁⱽᵂ°′ᵝᵞᵟᶿᵠᵡ",
);
const BELOW = scripts(
  "0123456789+−=()aehijklmnoprstuvxβγρϕχ",
  "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓᵦᵧᵨᵩᵪ",
);

const SIGNS = "+-=<>*";
const OPENING = "([{|⟨⌊⌈‖";

/** Thrown for what has no form on one line, such as a matrix. */
class NoWords extends Error {}

class Reader {
  private at = 0;
  constructor(private readonly tex: string) {}

  /** Up to the end of a group, or of the formula. */
  words(end = ""): FormulaWord[] {
    const words: FormulaWord[] = [];
    while (this.at < this.tex.length) {
      if (end && this.tex[this.at] === end) {
        this.at += 1;
        return words;
      }
      this.next(words);
    }
    if (end) throw new NoWords();
    return words;
  }

  private next(words: FormulaWord[]): void {
    const letter = this.tex[this.at];
    this.at += 1;
    if (/\s|~/.test(letter)) return;
    if (letter === "\\") this.command(words, this.name());
    else if (letter === "{") join(words, this.words("}"));
    else if (letter === "^") addScript(words, this.argument(), ABOVE, "^");
    else if (letter === "_") addScript(words, this.argument(), BELOW, "_");
    else if (letter === "'") add(words, "′");
    else if (SIGNS.includes(letter)) addSign(words, letter === "-" ? "−" : letter);
    else if (letter === ",") add(words, ", ");
    else if (letter === ":" && /\s/.test(this.tex[this.at] ?? "")) add(words, ": ");
    else if (/[}&%#$]/.test(letter)) throw new NoWords();
    else if (/\p{L}/u.test(letter)) addValue(words, letter);
    else add(words, letter);
  }

  private name(): string {
    const name = /^(?:[a-zA-Z]+\*?|[^a-zA-Z])/.exec(this.tex.slice(this.at))?.[0];
    if (!name) throw new NoWords();
    this.at += name.length;
    return name.replace("*", "") || name;
  }

  private skipSpace(): void {
    while (/\s/.test(this.tex[this.at] ?? "")) this.at += 1;
  }

  private argument(): FormulaWord[] {
    this.skipSpace();
    if (this.at >= this.tex.length) throw new NoWords();
    const words: FormulaWord[] = [];
    this.next(words);
    return words;
  }

  /** The letters between two brackets as they are written. */
  private written(): string {
    this.skipSpace();
    const inside = /^\{([^{}\\$]*)\}/.exec(this.tex.slice(this.at));
    if (!inside) throw new NoWords();
    this.at += inside[0].length;
    return inside[1];
  }

  private command(words: FormulaWord[], name: string): void {
    if (Object.hasOwn(SYMBOLS, name)) {
      const symbol = SYMBOLS[name];
      if (/\p{L}/u.test(symbol)) addValue(words, symbol);
      else add(words, symbol);
    } else if (Object.hasOwn(RELATIONS, name)) addSign(words, RELATIONS[name]);
    else if (FUNCTIONS.has(name)) addName(words, name);
    else if (SPACES.has(name)) addSpace(words);
    else if (SIZES.test(name)) this.skipDot(name);
    else if (UPRIGHT.has(name)) {
      if (name === "operatorname") addName(words, this.written());
      else add(words, this.written());
    } else if (LETTERS.has(name)) join(words, this.argument());
    else if (name === "mathbb") {
      const letter = this.written();
      if (!Object.hasOwn(DOUBLE, letter)) throw new NoWords();
      add(words, DOUBLE[letter]);
    } else if (/^[dt]?frac$/.test(name)) {
      const over = this.argument();
      const under = this.argument();
      endName(words);
      join(words, closed(over));
      add(words, "/");
      join(words, closed(under));
    } else if (name === "sqrt") this.root(words);
    else if (Object.hasOwn(ACCENTS, name)) {
      const inside = this.argument();
      const letter = textOf(inside);
      if ([...letter].length !== 1) throw new NoWords();
      endName(words);
      push(words, letter + ACCENTS[name], inside[0].slanted);
    } else throw new NoWords();
  }

  /** `\left.` stands for no bracket at all. */
  private skipDot(name: string): void {
    this.skipSpace();
    if (/^(?:left|right)$/.test(name) && this.tex[this.at] === ".") this.at += 1;
  }

  private root(words: FormulaWord[]): void {
    this.skipSpace();
    let degree = "";
    if (this.tex[this.at] === "[") {
      this.at += 1;
      degree = raised(textOf(this.words("]")), ABOVE) ?? "";
      if (!degree) throw new NoWords();
    }
    endName(words);
    push(words, `${degree}√`, false);
    join(words, closed(this.argument()));
  }
}

const textOf = (words: readonly FormulaWord[]) => words.map(({ text }) => text).join("");

function push(words: FormulaWord[], text: string, slanted: boolean): void {
  const last = words.at(-1);
  if (last?.slanted === slanted) last.text += text;
  else if (text) words.push({ text, slanted });
}

const lastLetter = (words: readonly FormulaWord[]) => words.at(-1)?.text.at(-1) ?? "";

// With its small letters above and below: log₂, ∑ᵢ₌₁ⁿ.
const NAME_END = /(?:\p{L}{2,}|[∑∏∐∫∬∭∮⋃⋂])[\p{Lm}\p{No}₊₋₌₍₎⁺⁻⁼⁽⁾]*$/u;

/** The name of a function never runs into the word behind it. */
function endName(words: FormulaWord[]): void {
  const last = words.at(-1);
  if (last && !last.slanted && NAME_END.test(last.text)) addSpace(words);
}

function add(words: FormulaWord[], text: string): void {
  if (/^\d/.test(text)) endName(words);
  push(words, text, false);
}

function addValue(words: FormulaWord[], text: string): void {
  endName(words);
  push(words, text, true);
}

function addSpace(words: FormulaWord[]): void {
  if (words.length > 0 && lastLetter(words) !== " ") push(words, " ", false);
}

function addName(words: FormulaWord[], name: string): void {
  if (/[\p{L}\p{N})\]]/u.test(lastLetter(words))) addSpace(words);
  push(words, name, false);
}

/** A sign stands between two values. At a start it belongs to the value behind it. */
function addSign(words: FormulaWord[], sign: string): void {
  const last = lastLetter(words);
  const starts = !last || OPENING.includes(last) || last === " " || last === "/";
  if (starts) push(words, /[+−±∓]/.test(sign) ? sign : `${sign} `, false);
  else push(words, ` ${sign} `, false);
}

function join(words: FormulaWord[], more: readonly FormulaWord[]): void {
  if (more.length > 0) endName(words);
  for (const { text, slanted } of more) push(words, text, slanted);
}

/** In round brackets when it is more than one value. */
function closed(words: FormulaWord[]): FormulaWord[] {
  const text = textOf(words).trim();
  if (!text) throw new NoWords();
  if (/^(?:\d+(?:[.,]\d+)?|\p{L}[\p{M}\p{Lm}\p{No}₀-₉⁰-⁹]*|[∂∞]\p{L}?)$/u.test(text)) return words;
  return [{ text: "(", slanted: false }, ...words, { text: ")", slanted: false }];
}

function raised(text: string, letters: ReadonlyMap<string, string>): string | null {
  const small = [...text.replaceAll(" ", "")].map((letter) => letters.get(letter));
  return small.length > 0 && small.every((letter) => letter !== undefined) ? small.join("") : null;
}

function addScript(
  words: FormulaWord[],
  script: FormulaWord[],
  letters: ReadonlyMap<string, string>,
  mark: string,
): void {
  const text = textOf(script).trim();
  const small = raised(text, letters);
  if (!text) throw new NoWords();
  if (small) push(words, small, words.at(-1)?.slanted ?? false);
  else push(words, [...text].length === 1 ? mark + text : `${mark}(${text})`, false);
}

/**
 * A formula inside of a sentence, in letters that flow with it: E = mc². Null for an error and for
 * what has no such form.
 */
export function formulaWords(tex: string): FormulaWord[] | null {
  try {
    const words = new Reader(tex).words();
    const last = words.at(-1);
    if (last) last.text = last.text.trimEnd();
    return textOf(words).trim() ? words : null;
  } catch {
    return null;
  }
}

/** The same on one line, or the source of the formula. */
export function formulaText(tex: string): string {
  const words = formulaWords(tex);
  return words ? textOf(words) : tex;
}
