import React, { useEffect } from "react";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { FilesBrowser } from "@features/files/components/FilesBrowser";

export function FilesListScreen() {
  const { folder } = useLocalSearchParams<{ folder?: string }>();
  const navigation = useNavigation();
  // A link names the folder in the address of the root. The folder then opens over it once, and
  // the param goes, so coming back to the root does not open it again.
  useEffect(() => {
    if (!folder) return;
    // On a cold start the stack around this screen takes no action before its own first effect.
    const timer = setTimeout(() => {
      navigation.setParams({ folder: undefined } as never);
      navigation.dispatch(StackActions.push("files/folder/[id]", { id: folder }));
    });
    return () => clearTimeout(timer);
  }, [folder, navigation]);
  return <FilesBrowser />;
}

export function FolderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <FilesBrowser folderId={id} />;
}
