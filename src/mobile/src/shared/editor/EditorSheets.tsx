import React from "react";
import { BlockSheet } from "@shared/editor/BlockSheet";
import { InsertSheet } from "@shared/editor/InsertSheet";
import { TableSheet } from "@shared/editor/TableSheet";
import type { TextEditor } from "@shared/editor/useTextEditor";
import { useUniffy } from "@core/providers/UniffyContext";

/** The sheets that the tools and the blocks of an editor open. */
export function EditorSheets({ editor: { sheets } }: { editor: TextEditor }) {
  const { openFilePicker } = useUniffy();
  const { insert, block, table } = sheets;
  return (
    <>
      <InsertSheet
        visible={insert.visible}
        onClose={insert.close}
        onPicked={insert.insertFiles}
        onExistingFile={openFilePicker}
      />
      <BlockSheet
        target={block.target}
        visible={block.visible}
        onClose={block.close}
        onEditTable={sheets.openTable}
        onSaveText={sheets.saveBlockText}
        onMove={sheets.moveBlock}
        onDelete={sheets.deleteBlock}
      />
      <TableSheet
        state={table.state}
        onClose={table.close}
        onSave={table.save}
        onSaveAsNew={table.saveAsNew}
      />
    </>
  );
}
