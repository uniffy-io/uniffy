import React from "react";
import { DomainStack } from "@shared/navigation/DomainStack";
import type { TabName } from "@shared/navigation/tabRoutes";

// A page that a link opens has the first screen of its tab below it.
export const unstable_settings = {
  home: { anchor: "index" },
  notes: { anchor: "notes/index" },
  calendar: { anchor: "calendar/index" },
  chat: { anchor: "chat/index" },
  files: { anchor: "files/index" },
  projects: { anchor: "projects/index" },
};

export default function Layout({ segment }: { segment: TabName }) {
  return <DomainStack tab={segment} />;
}
