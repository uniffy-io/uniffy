import { Button } from "@/components/ui/button";

interface TablePaginationProps {
  /** Zero-based. */
  page: number;
  pageSize: number;
  totalCount: number;
  onChange: (page: number) => void;
}

/** Row under a table with numbered pages: the visible range on the left, the page steps right. */
export function TablePagination({ page, pageSize, totalCount, onChange }: TablePaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const range =
    totalCount > 0
      ? `${page * pageSize + 1}-${Math.min((page + 1) * pageSize, totalCount)} of ${totalCount}`
      : "0";

  return (
    <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
      <span>{range}</span>
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="xs" disabled={page <= 0} onClick={() => onChange(page - 1)}>
          Prev
        </Button>
        <span>
          Page {page + 1} / {totalPages}
        </span>
        <Button
          variant="ghost"
          size="xs"
          disabled={page + 1 >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
