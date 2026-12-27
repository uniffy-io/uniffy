import { Skeleton } from "@/components/ui/skeleton";

export function ProjectsListSkeleton() {
  return (
    <div className="px-2 pt-1 pb-2 space-y-1 animate-in fade-in-0 duration-300">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex items-center gap-2.5 px-2 py-2">
          <Skeleton variant="rectangular" className="w-4 h-4 shrink-0" />
          <Skeleton
            variant="text"
            className={`h-3.5 ${i % 3 === 0 ? "w-32" : i % 3 === 1 ? "w-24" : "w-28"}`}
          />
        </div>
      ))}
    </div>
  );
}
