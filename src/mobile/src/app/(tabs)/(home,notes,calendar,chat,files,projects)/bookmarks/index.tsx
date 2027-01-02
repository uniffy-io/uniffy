import React from "react";
import { Redirect } from "expo-router";

// Keeps links to /bookmarks working. Bookmarks are a part of the Library.
export default function BookmarksRedirect() {
  return <Redirect href={"/library" as any} />;
}
