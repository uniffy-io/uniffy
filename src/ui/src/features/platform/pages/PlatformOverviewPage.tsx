import { Link } from "react-router-dom";
import {
  Buildings,
  Users,
  Envelope,
  Key,
  ClipboardText,
  HardDrives,
  Lifebuoy,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { RealtimeBufferCard } from "@/features/platform/components/RealtimeBufferCard";
import {
  REALTIME_BUFFER_POLL_MS,
  useRealtimeBufferStatus,
} from "@/features/platform/hooks/useRealtimeBufferStatus";
import { PageHeader, PageContainer } from "@/components/ui/page";

interface OverviewCard {
  title: string;
  path: string;
  icon: Icon;
}

const cards: OverviewCard[] = [
  {
    title: "Organizations",
    path: "/platform/organizations",
    icon: Buildings,
  },
  {
    title: "Users",
    path: "/platform/users",
    icon: Users,
  },
  {
    title: "Support sessions",
    path: "/platform/sessions",
    icon: Lifebuoy,
  },
  {
    title: "Mail",
    path: "/platform/mail",
    icon: Envelope,
  },
  {
    title: "Encryption",
    path: "/platform/encryption",
    icon: Key,
  },
  {
    title: "Audit",
    path: "/platform/audit",
    icon: ClipboardText,
  },
  {
    title: "Server settings",
    path: "/platform/server-settings",
    icon: HardDrives,
  },
];

export function PlatformOverviewPage() {
  useDocumentTitle("Platform");
  const realtimeBuffer = useRealtimeBufferStatus();

  return (
    <PageContainer>
      <PageHeader title="Platform overview" />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <Link
              key={c.path}
              to={c.path}
              className="flex items-center gap-2 rounded-xl bg-surface p-4 shadow-edge transition-shadow duration-150 hover:shadow-edge-strong"
            >
              <Icon size={20} weight="duotone" className="shrink-0 text-muted-foreground" />
              <span className="font-medium text-foreground">{c.title}</span>
            </Link>
          );
        })}
      </div>

      <RealtimeBufferCard
        status={realtimeBuffer.status}
        stale={realtimeBuffer.stale}
        pollSeconds={REALTIME_BUFFER_POLL_MS / 1000}
      />
    </PageContainer>
  );
}
