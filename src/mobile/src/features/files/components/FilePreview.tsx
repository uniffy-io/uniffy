import React, { useMemo, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { WebView } from "react-native-webview";
import { ArrowsOut } from "phosphor-react-native";
import { assetAuthHeaders } from "@core/auth/assetAuth";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { AudioPreview } from "@features/files/components/AudioPreview";
import { FullscreenViewer } from "@shared/media/FullscreenViewer";
import { PreviewNotice } from "@features/files/components/PreviewNotice";
import { TextPreview } from "@features/files/components/TextPreview";
import { VideoPreview } from "@features/files/components/VideoPreview";
import { buildFileUrl, buildThumbnailUrl, supportsThumbnail } from "@shared/media/fileUrls";
import { usePreviewHeight } from "@features/files/usePreviewHeight";
import { PHOTO_RATIO, ratioOf } from "@shared/media/shapes";
import type { MediaSource } from "@shared/media/mediaSource";
import { usePicture } from "@shared/media/usePicture";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";

const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "tsv",
  "log",
  "xml",
  "yaml",
  "yml",
  "ini",
  "toml",
  "js",
  "jsx",
  "ts",
  "tsx",
  "py",
  "go",
  "rs",
  "java",
  "kt",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "cs",
  "rb",
  "php",
  "sh",
  "bash",
  "sql",
  "css",
  "scss",
  "html",
  "svg",
]);
const PAGE_RATIO = 1 / Math.SQRT2;

type PreviewKind = "image" | "audio" | "pdf" | "text" | "video" | "other";

function previewKind(mimeType: string, ext: string): PreviewKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.includes("pdf") || ext === "pdf") {
    // Android's WebView cannot show a PDF.
    return Platform.OS === "android" ? "other" : "pdf";
  }
  if (
    mimeType.startsWith("text/") ||
    mimeType.includes("json") ||
    mimeType.includes("xml") ||
    mimeType.includes("javascript") ||
    TEXT_EXTS.has(ext)
  ) {
    return "text";
  }
  return "other";
}

/** The file itself, from edge to edge of the page. */
export function FilePreview({
  fileId,
  filename,
  mimeType,
  ext,
  version,
  organizationId,
  size,
}: {
  fileId: string;
  filename: string;
  mimeType: string;
  ext: string;
  version: number;
  organizationId: string;
  /** Pixels of a picture or video, as far as the server knows them. */
  size?: { width?: number; height?: number };
}) {
  const uri = buildFileUrl(organizationId, fileId);
  const source = useMemo(() => ({ file: { organizationId, fileId } }), [organizationId, fileId]);
  switch (previewKind(mimeType, ext)) {
    case "image":
      return (
        <ImagePreview source={source} version={version} filename={filename} ext={ext} size={size} />
      );
    case "video":
      return <VideoPreview fileId={fileId} organizationId={organizationId} />;
    case "audio":
      return <AudioPreview fileId={fileId} organizationId={organizationId} />;
    case "pdf":
      return <PdfPreview uri={uri} filename={filename} />;
    case "text":
      return <TextPreview uri={uri} filename={filename} ext={ext} />;
    case "other":
      return supportsThumbnail(mimeType) ? (
        <PagePreview
          uri={buildThumbnailUrl(organizationId, fileId, version)}
          ext={ext}
          mimeType={mimeType}
        />
      ) : (
        <NoPreview ext={ext} mimeType={mimeType} />
      );
  }
}

function NoPreview({ ext, mimeType }: { ext: string; mimeType: string }) {
  return (
    <PreviewNotice ext={ext} mimeType={mimeType} text="This type of file has no preview here." />
  );
}

function ImagePreview({
  source,
  version,
  filename,
  ext,
  size,
}: {
  source: MediaSource;
  version: number;
  filename: string;
  ext: string;
  size?: { width?: number; height?: number };
}) {
  const T = useTheme();
  const picture = usePicture(source, version);
  const [fullscreen, setFullscreen] = useState(false);
  const height = usePreviewHeight(ratioOf(picture.size ?? size, PHOTO_RATIO));

  if (picture.failed) {
    return (
      <PreviewNotice
        ext={ext}
        mimeType="image/*"
        text="The preview could not be loaded."
        onRetry={picture.retry}
      />
    );
  }
  return (
    <>
      <Touch
        feedback="none"
        onPress={() => setFullscreen(true)}
        accessibilityRole="imagebutton"
        accessibilityLabel={filename}
        accessibilityHint="Opens the picture in full screen"
        style={{ height, backgroundColor: T.surface }}
        testID="file-preview-image"
      >
        <Image
          key={picture.imageKey}
          {...picture.image}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          transition={150}
        />
      </Touch>
      <FullscreenViewer
        visible={fullscreen}
        onClose={() => setFullscreen(false)}
        title={filename}
        uri={picture.uri}
        headers={picture.headers}
        kind="image"
      />
    </>
  );
}

/** First page of a document the platform cannot open, as the server drew it. */
function PagePreview({ uri, ext, mimeType }: { uri: string; ext: string; mimeType: string }) {
  const T = useTheme();
  const height = usePreviewHeight(1);
  const [failed, setFailed] = useState(false);
  if (failed) return <NoPreview ext={ext} mimeType={mimeType} />;
  return (
    <View style={[styles.page, { height, backgroundColor: T.surface }]}>
      <Image
        source={{ uri, headers: assetAuthHeaders() }}
        cachePolicy="memory"
        style={styles.fill}
        contentFit="contain"
        transition={150}
        accessibilityLabel="First page"
        onError={() => setFailed(true)}
      />
    </View>
  );
}

function PdfPreview({ uri, filename }: { uri: string; filename: string }) {
  const T = useTheme();
  const height = usePreviewHeight(PAGE_RATIO);
  const [fullscreen, setFullscreen] = useState(false);
  return (
    <View style={{ height, backgroundColor: T.surface }}>
      {/* Authenticated bytes stay out of the WebView's disk cache. */}
      <WebView
        source={{ uri, headers: assetAuthHeaders() }}
        style={[styles.fill, { backgroundColor: T.surface }]}
        cacheEnabled={false}
        cacheMode="LOAD_NO_CACHE"
        originWhitelist={["*"]}
        startInLoadingState
        renderLoading={() => (
          <View style={[StyleSheet.absoluteFill, styles.center]}>
            <ActivityIndicator color={T.accentText} accessibilityLabel="Loading the preview" />
          </View>
        )}
      />
      <Touch
        borderless
        onPress={() => setFullscreen(true)}
        accessibilityRole="button"
        accessibilityLabel="Full screen"
        style={[styles.expand, styles.center]}
      >
        <ArrowsOut size={22} color="white" />
      </Touch>
      <FullscreenViewer
        visible={fullscreen}
        onClose={() => setFullscreen(false)}
        title={filename}
        uri={uri}
        headers={assetAuthHeaders()}
        kind="pdf"
      />
    </View>
  );
}

const TARGET = perPlatform(TOUCH);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center" },
  page: { padding: SPACE.lg },
  // Dark on any page, since the page behind it is mostly white.
  expand: {
    position: "absolute",
    top: SPACE.sm,
    right: SPACE.sm,
    width: TARGET,
    height: TARGET,
    borderRadius: TARGET / 2,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
});
