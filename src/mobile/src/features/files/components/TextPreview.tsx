import React, { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { SheetHeader } from "@shared/components/SheetHeader";
import { MentionSheetScope } from "@shared/mentions/MentionSheet";
import { SheetScroll } from "@shared/components/SheetScroll";
import { useTheme } from "@shared/hooks/useTheme";
import { PreviewNotice } from "@features/files/components/PreviewNotice";
import { assetAuthHeaders } from "@core/auth/assetAuth";
import { MIN_PREVIEW_HEIGHT } from "@features/files/usePreviewHeight";
import { withAlpha } from "@theme/colorUtils";
import { GUTTER, SPACE } from "@theme/tokens";
import { MONO } from "@theme/typography";

// More than this freezes a phone while it lays the text out.
const READ_LIMIT = 100_000;
// Enough to fill the preview at any text size.
const EXCERPT_LIMIT = 3_000;
const EXCERPT_HEIGHT = 320;
const FADE = 72;
const MARKDOWN_EXTS = new Set(["md", "markdown"]);

export function TextPreview({
  uri,
  filename,
  ext,
}: {
  uri: string;
  filename: string;
  ext: string;
}) {
  const T = useTheme();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [height, setHeight] = useState(0);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Not an RPC: asset read from the login server, authenticated by
        // assetAuthHeaders instead of the Connect transport.
        // eslint-disable-next-line no-restricted-globals
        const res = await fetch(uri, {
          headers: assetAuthHeaders(),
          credentials: "omit",
          cache: "no-store",
        });
        if (!res.ok) throw new Error(String(res.status));
        const body = await res.text();
        if (!cancelled) setText(body.slice(0, READ_LIMIT));
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [uri, attempt]);

  if (error) {
    return (
      <PreviewNotice
        ext={ext}
        text="The preview could not be loaded."
        onRetry={() => {
          setError(false);
          setAttempt((count) => count + 1);
        }}
      />
    );
  }
  if (text === null) {
    return (
      <View style={[styles.loading, { backgroundColor: T.surface }]}>
        <ActivityIndicator color={T.accentText} accessibilityLabel="Loading the preview" />
      </View>
    );
  }
  if (!text.trim()) return <PreviewNotice ext={ext} text="This file is empty." />;

  const cut = text.length > EXCERPT_LIMIT || height > EXCERPT_HEIGHT;
  return (
    <View style={{ backgroundColor: T.surface }}>
      <View style={styles.excerpt}>
        <View
          style={styles.excerptText}
          onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        >
          <FileText ext={ext}>{text.slice(0, EXCERPT_LIMIT)}</FileText>
        </View>
        {cut ? (
          <LinearGradient
            pointerEvents="none"
            colors={[withAlpha(T.surface, 0), T.surface]}
            style={styles.fade}
          />
        ) : null}
      </View>
      {cut ? (
        <Button
          kind="plain"
          label="Show all"
          accessibilityHint="Opens the whole text"
          onPress={() => setReading(true)}
          style={styles.more}
        />
      ) : null}

      <BottomSheet visible={reading} onClose={() => setReading(false)} fill>
        <MentionSheetScope>
          <SheetHeader title={filename} />
          <SheetScroll contentContainerStyle={styles.reader}>
            <FileText ext={ext}>{text}</FileText>
          </SheetScroll>
        </MentionSheetScope>
      </BottomSheet>
    </View>
  );
}

function FileText({ ext, children }: { ext: string; children: string }) {
  if (MARKDOWN_EXTS.has(ext.toLowerCase()))
    return <MarkdownRenderer content={children} place="files" />;
  return (
    <AppText selectable style={styles.code}>
      {children}
    </AppText>
  );
}

const styles = StyleSheet.create({
  loading: { height: MIN_PREVIEW_HEIGHT, alignItems: "center", justifyContent: "center" },
  excerpt: { maxHeight: EXCERPT_HEIGHT, overflow: "hidden" },
  // Keeps its own height inside the shorter parent, which tells whether text is hidden.
  excerptText: { flexShrink: 0, paddingHorizontal: GUTTER, paddingVertical: SPACE.lg },
  code: { fontFamily: MONO, fontSize: 14, lineHeight: 20 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: FADE },
  more: { alignSelf: "center", marginBottom: SPACE.xs },
  reader: { paddingHorizontal: GUTTER, paddingBottom: SPACE.lg },
});
