import { Alert, AppState } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { isIOS } from "@theme/platform";

/** A copy of what a person chose. Delete it with `deletePickedFile` when it is done with. */
export type PickedFile = { uri: string; name: string; mimeType: string; size: number };

// The first views after a pause are drawn later than the commands given to them.
const RESUME_MS = 250;

/** Android hands the files over while the app is still behind the picker, where a field takes no cursor. */
async function inFront(): Promise<void> {
  if (isIOS) return;
  if (AppState.currentState !== "active") {
    await new Promise<void>((resolve) => {
      const listener = AppState.addEventListener("change", (state) => {
        if (state !== "active") return;
        listener.remove();
        resolve();
      });
    });
  }
  await new Promise((resolve) => setTimeout(resolve, RESUME_MS));
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");

/** Photos and videos of the library. Empty when the person chose nothing. */
export async function pickPhotos(): Promise<PickedFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    orderedSelection: true,
    // The default hands over HEIC pictures as they are, and most browsers cannot show them.
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    quality: 0.9,
  });
  await inFront();
  return (result.assets ?? []).map(({ uri, fileName, mimeType = "image/jpeg", fileSize }) => ({
    uri,
    name: fileName || `media-${Date.now()}.${mimeType.split("/")[1] ?? "jpg"}`,
    mimeType,
    size: fileSize ?? 0,
  }));
}

export async function takePhoto(): Promise<PickedFile[]> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    Alert.alert("Camera access needed", "Enable camera access in Settings to take photos.");
    return [];
  }
  const result = await ImagePicker.launchCameraAsync({ quality: 0.85, exif: false });
  await inFront();
  return (result.assets ?? []).map(({ uri, mimeType, fileSize }) => ({
    uri,
    // Android calls a new photo by a random id.
    name: `Photo_${stamp()}.jpg`,
    mimeType: mimeType ?? "image/jpeg",
    size: fileSize ?? 0,
  }));
}

/** Files of the phone, all of them or only those of the media types, such as "audio/*". */
export async function pickDocuments(types?: string[]): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: types,
    multiple: true,
    copyToCacheDirectory: true,
  });
  await inFront();
  return (result.assets ?? []).map(({ uri, name, mimeType, size }) => ({
    uri,
    name,
    mimeType: mimeType ?? "application/octet-stream",
    size: size ?? 0,
  }));
}
