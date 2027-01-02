import React from "react";
import { Redirect } from "expo-router";

// Keeps links to /tags working. Tags are a part of the Library.
export default function TagsRedirect() {
  return <Redirect href={"/library/tags" as any} />;
}
