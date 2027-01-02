import { RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView as CodeView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { Plugin, type EditorState } from "@milkdown/prose/state";
import type { DecorationSet as PeerCarets, EditorView } from "@milkdown/prose/view";
import { yCursorPlugin, yCursorPluginKey } from "y-prosemirror";
import type { Awareness } from "y-protocols/awareness";
import { identityPaint } from "@/config/theme/brandGradients";

interface Peer {
  name?: string;
}

// Peer paint is derived from the display name, the same way avatars are, so a
// caret and its owner's avatar always carry one identity.
function buildCaret(peer: Peer | null): HTMLElement {
  const name = peer?.name ?? "Anonymous";
  const paint = identityPaint(name);

  const caret = document.createElement("span");
  caret.classList.add("uniffy-yjs-cursor");
  caret.setAttribute("style", `background-color: ${paint.solid}`);

  const flag = document.createElement("div");
  flag.classList.add("uniffy-yjs-cursor__flag");
  flag.setAttribute("style", `background-image: ${paint.gradient}`);
  flag.textContent = name;

  caret.appendChild(flag);
  return caret;
}

function buildSelection(peer: Peer | null): { class: string; style: string } {
  const paint = identityPaint(peer?.name ?? "Anonymous");
  return {
    class: "uniffy-yjs-selection",
    style: `background-color: ${paint.translucent}`,
  };
}

/** A code block is an editor of its own; the focus inside it still is the focus of this one. */
function caretPlugin(awareness: Awareness): Plugin {
  const { spec }: Plugin = yCursorPlugin(awareness, {
    cursorBuilder: buildCaret,
    selectionBuilder: buildSelection,
  });
  const hasFocus = (view: EditorView) => view.dom.contains(view.root.activeElement);
  return new Plugin({
    ...spec,
    view: (view) =>
      spec.view!(Object.create(view, { hasFocus: { value: () => hasFocus(view) } }) as EditorView),
  });
}

class CodeCaret extends WidgetType {
  constructor(private readonly peer: Peer | null) {
    super();
  }

  override eq(other: CodeCaret): boolean {
    return other.peer?.name === this.peer?.name;
  }

  override toDOM(): HTMLElement {
    return buildCaret(this.peer);
  }
}

const setCodeCarets = StateEffect.define<DecorationSet>();
const codeCarets = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (carets, transaction) =>
    transaction.effects.reduce(
      (drawn, effect) => (effect.is(setCodeCarets) ? effect.value : drawn),
      carets.map(transaction.changes),
    ),
  provide: (field) => CodeView.decorations.from(field),
});

const caretsOf = (state: EditorState) => yCursorPluginKey.getState(state) as PeerCarets;

function drawCodeCarets(view: EditorView, awareness: Awareness): void {
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== "code_block") return !node.isTextblock;
    const dom = view.nodeDOM(pos);
    const code = dom instanceof HTMLElement ? CodeView.findFromDOM(dom) : null;
    if (!code) return false;
    const start = pos + 1;
    const carets = caretsOf(view.state)
      .find(start, start + node.content.size, ({ key }) => key !== undefined)
      .map(({ from, spec }) => {
        const peer = awareness.getStates().get(Number(spec.key))?.user ?? null;
        const widget = new CodeCaret(peer);
        return Decoration.widget({ widget, side: 1 }).range(
          Math.min(from - start, code.state.doc.length),
        );
      });
    const next = Decoration.set(carets, true);
    if (!RangeSet.eq([code.state.field(codeCarets)], [next]))
      code.dispatch({ effects: setCodeCarets.of(next) });
    return false;
  });
}

/** Shows where others type, and others where this person types, code blocks included. */
export function createPeerCursors(awareness: Awareness): {
  plugins: Plugin[];
  codeExtension: Extension;
} {
  let draw = () => {};
  const codeCaretPlugin = new Plugin({
    view: (editor) => {
      draw = () => drawCodeCarets(editor, awareness);
      return {
        update: (view, previous) => {
          if (caretsOf(view.state) !== caretsOf(previous)) draw();
        },
        destroy: () => {
          draw = () => {};
        },
      };
    },
  });
  // The editor of a code block first exists once the block scrolls into view.
  const drawWhenBuilt = ViewPlugin.define(() => {
    queueMicrotask(() => draw());
    return {};
  });
  return {
    plugins: [caretPlugin(awareness), codeCaretPlugin],
    codeExtension: [codeCarets, drawWhenBuilt],
  };
}
