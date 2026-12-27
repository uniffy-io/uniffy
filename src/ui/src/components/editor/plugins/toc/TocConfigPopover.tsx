import type { RefObject } from "react";
import { PortalMenu } from "@/components/ui/portal-menu";
import { Select } from "@/components/ui/select";
import type { TocAttrs } from "@/components/editor/plugins/toc/tocTypes";

interface TocConfigPopoverProps {
  triggerRef: RefObject<HTMLElement | null>;
  attrs: TocAttrs;
  onChange: (patch: Partial<TocAttrs>) => void;
  onClose: () => void;
}

const LEVEL_OPTIONS = [1, 2, 3, 4, 5, 6].map((n) => ({ value: n, label: `H${n}` }));
const STYLE_OPTIONS = [
  { value: "flat", label: "Flat" },
  { value: "nested", label: "Nested" },
] as const;
const BULLET_OPTIONS = [
  { value: "none", label: "None" },
  { value: "disc", label: "Bullet" },
  { value: "dash", label: "Dash" },
  { value: "number", label: "Number" },
] as const;

export function TocConfigPopover({ triggerRef, attrs, onChange, onClose }: TocConfigPopoverProps) {
  return (
    <PortalMenu open onClose={onClose} triggerRef={triggerRef} className="w-60 p-3">
      <div className="space-y-3" contentEditable={false}>
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">From</label>
          <Select<number>
            value={attrs.min}
            onChange={(min) => onChange({ min: Math.min(min, attrs.max) })}
            options={LEVEL_OPTIONS}
            size="sm"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">To</label>
          <Select<number>
            value={attrs.max}
            onChange={(max) => onChange({ max: Math.max(max, attrs.min) })}
            options={LEVEL_OPTIONS}
            size="sm"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">Style</label>
          <Select<TocAttrs["style"]>
            value={attrs.style}
            onChange={(style) => onChange({ style })}
            options={
              STYLE_OPTIONS as unknown as {
                value: TocAttrs["style"];
                label: string;
              }[]
            }
            size="sm"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">Bullets</label>
          <Select<TocAttrs["bullets"]>
            value={attrs.bullets}
            onChange={(bullets) => onChange({ bullets })}
            options={
              BULLET_OPTIONS as unknown as {
                value: TocAttrs["bullets"];
                label: string;
              }[]
            }
            size="sm"
          />
        </div>
      </div>
    </PortalMenu>
  );
}
