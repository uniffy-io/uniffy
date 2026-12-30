import Constants from "expo-constants";
import { Platform } from "react-native";

/** Cache subdirectory that holds downloaded files, as `<userId>/<organizationId>/<name>`. */
export const DOWNLOADS_CACHE_DIRECTORY = "downloads";

// The pickers and the camera leave a copy of what the person chose under these names.
const TEMPORARY_DIRECTORIES = [DOWNLOADS_CACHE_DIRECTORY, "ImagePicker", "DocumentPicker"];

type LegacyFileSystem = {
  cacheDirectory: string | null;
  deleteAsync: (uri: string, options: { idempotent: boolean }) => Promise<void>;
};

// A build without the native module never stored a file either.
function loadFileSystem(): LegacyFileSystem | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-file-system/legacy") as LegacyFileSystem;
  } catch {
    return null;
  }
}

/** iOS hands a picked document over as a copy in this folder, and the picker copies it once more. */
function inboxDirectory(cacheDirectory: string): string | null {
  const bundleIdentifier = Constants.expoConfig?.ios?.bundleIdentifier;
  const container = cacheDirectory.split("Library/Caches/")[0];
  if (Platform.OS !== "ios" || !bundleIdentifier || container === cacheDirectory) return null;
  return `${container}tmp/${bundleIdentifier}-Inbox`;
}

function deleteInbox(fileSystem: LegacyFileSystem): void {
  const inbox = fileSystem.cacheDirectory && inboxDirectory(fileSystem.cacheDirectory);
  if (inbox) void fileSystem.deleteAsync(inbox, { idempotent: true }).catch(() => {});
}

/** Removes copies a crash or an unfinished share left behind. */
export function deleteTemporaryFiles(): void {
  const fileSystem = loadFileSystem();
  if (!fileSystem?.cacheDirectory) return;
  for (const directory of TEMPORARY_DIRECTORIES)
    void fileSystem
      .deleteAsync(`${fileSystem.cacheDirectory}${directory}`, { idempotent: true })
      .catch(() => {});
  deleteInbox(fileSystem);
}

/** Deletes a picked file once it is uploaded or given up. Files outside the app's cache stay. */
export function deletePickedFile(uri: string): void {
  const fileSystem = loadFileSystem();
  if (!fileSystem?.cacheDirectory || !uri.startsWith(fileSystem.cacheDirectory)) return;
  void fileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  deleteInbox(fileSystem);
}
