import React from "react";
import { Redirect, useLocalSearchParams } from "expo-router";

// Keeps links to /tags/[id] working. The tag opens in the Library, with its params.
export default function TagRedirect() {
  const params = useLocalSearchParams<{ id: string; name?: string }>();
  return <Redirect href={{ pathname: "/library/tags/[id]", params } as any} />;
}
