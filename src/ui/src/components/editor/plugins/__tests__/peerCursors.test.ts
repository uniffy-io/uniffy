import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState as CodeState, type TransactionSpec } from "@codemirror/state";
import { EditorView as CodeView, type WidgetType } from "@codemirror/view";
import { Schema } from "@milkdown/prose/model";
import { EditorState, TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import {
  absolutePositionToRelativePosition,
  initProseMirrorDoc,
  prosemirrorToYXmlFragment,
  yCursorPluginKey,
  ySyncPlugin,
} from "y-prosemirror";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { createPeerCursors } from "@/components/editor/plugins/peerCursors";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    code_block: { group: "block", content: "text*", code: true },
    text: {},
  },
});

const CODE_BLOCK = "intro".length + 2;

/** One person's editor of a shared document, as far as the cursor plugins look at it. */
function openEditor(source?: Y.Doc) {
  const ydoc = new Y.Doc();
  const fragment = ydoc.getXmlFragment("prosemirror");
  if (source) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(source));
  else {
    const { paragraph, code_block } = schema.nodes;
    const blocks = [
      paragraph.create(null, schema.text("intro")),
      code_block.create(null, schema.text("const a = 1;")),
    ];
    prosemirrorToYXmlFragment(schema.node("doc", null, blocks), fragment);
  }
  const awareness = new Awareness(ydoc);
  const cursors = createPeerCursors(awareness);
  const { doc, mapping } = initProseMirrorDoc(fragment, schema);
  const state = EditorState.create({
    doc,
    plugins: [ySyncPlugin(fragment, { mapping }), ...cursors.plugins],
  });
  const at = (position: number) =>
    absolutePositionToRelativePosition(position, fragment, mapping) as Y.RelativePosition;
  return { ydoc, awareness, cursors, state, at };
}

describe("createPeerCursors", () => {
  const awarenesses: Awareness[] = [];
  afterEach(() => {
    awarenesses.splice(0).forEach((awareness) => awareness.destroy());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the own cursor while the focus is in the editor of a code block", () => {
    const { awareness, cursors, state, at } = openEditor();
    awarenesses.push(awareness);
    const code = {};
    const dom = Object.assign(new EventTarget(), { contains: (node: unknown) => node === code });
    const view = {
      dom,
      root: { activeElement: code as unknown },
      hasFocus: () => false,
      state: state.apply(state.tr.setSelection(TextSelection.create(state.doc, CODE_BLOCK + 5))),
    };
    const shown = cursors.plugins[0].spec.view!(view as unknown as EditorView);

    shown.update!(view as unknown as EditorView, state);
    dom.dispatchEvent(new Event("focusin"));
    const cursor = awareness.getLocalState()?.cursor;
    expect(Y.compareRelativePositions(cursor.head, at(CODE_BLOCK + 5))).toBe(true);

    view.root.activeElement = null;
    dom.dispatchEvent(new Event("focusout"));
    expect(awareness.getLocalState()?.cursor).toBeNull();
    shown.destroy!();
  });

  it("draws the cursor of a peer inside a code block and takes it away again", () => {
    class Element {}
    vi.stubGlobal("HTMLElement", Element);
    const own = openEditor();
    const peer = openEditor(own.ydoc);
    awarenesses.push(own.awareness, peer.awareness);
    const code = {
      state: CodeState.create({ doc: "const a = 1;", extensions: own.cursors.codeExtension }),
      dispatch(spec: TransactionSpec) {
        this.state = this.state.update(spec).state;
      },
    };
    vi.spyOn(CodeView, "findFromDOM").mockReturnValue(code as unknown as CodeView);
    const view = { state: own.state, nodeDOM: () => new Element() };
    const shown = own.cursors.plugins[1].spec.view!(view as unknown as EditorView);
    const placeCursor = (position: number | null) => {
      const place = position === null ? null : peer.at(position);
      peer.awareness.setLocalState({
        user: { name: "Bob" },
        cursor: place && { anchor: place, head: place },
      });
      const update = encodeAwarenessUpdate(peer.awareness, [peer.ydoc.clientID]);
      applyAwarenessUpdate(own.awareness, update, "remote");
      const previous = view.state;
      view.state = previous.apply(
        previous.tr.setMeta(yCursorPluginKey, { awarenessUpdated: true }),
      );
      shown.update!(view as unknown as EditorView, previous);
    };
    const drawn = () => {
      const carets: [number, unknown][] = [];
      for (const set of code.state.facet(CodeView.decorations))
        if (typeof set !== "function")
          set.between(0, code.state.doc.length, (from, _to, { spec }) => {
            carets.push([from, (spec.widget as WidgetType & { peer: unknown }).peer]);
          });
      return carets;
    };

    placeCursor(CODE_BLOCK + 6);
    expect(drawn()).toEqual([[5, { name: "Bob", color: "#ffa500" }]]);
    placeCursor(3);
    expect(drawn()).toEqual([]);
    placeCursor(CODE_BLOCK + 1);
    expect(drawn()).toHaveLength(1);
    placeCursor(null);
    expect(drawn()).toEqual([]);
    shown.destroy!();
  });
});
