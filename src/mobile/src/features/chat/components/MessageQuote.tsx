import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { CaretDown, CaretUp } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { useLiveText } from "@shared/mentions/mentionStore";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";
import type { SerializedReplyContext } from "@features/chat/chatSerializer";
import { MESSAGE_LINE_SLOP } from "@features/chat/messageMetrics";
import { messagePreview } from "@features/chat/messagePreview";

// The send path snapshots the quoted message as content[:150], so an expanded
// quote can only ever show that much of a longer original.
const PREVIEW_MAX_CHARS = 150;

const CARET = 16;
const CARET_SLOP = {
  top: perPlatform(TOUCH) - CARET - SPACE.xs,
  bottom: SPACE.xs,
  left: SPACE.md,
  right: perPlatform(TOUCH) - CARET - SPACE.md,
};

/**
 * The message this one answers. A press goes there, where the screen has it, and the arrow opens the
 * text in place.
 */
export function MessageQuote({
  quote,
  onPress,
}: {
  quote: SerializedReplyContext;
  onPress?: () => void;
}) {
  const T = useTheme();
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((value) => !value), []);
  const content = useLiveText(quote.contentPreview);
  // The original of an attachment alone slices to "".
  const preview = useMemo(() => {
    if (!content) return "Attachment";
    const text = messagePreview(content);
    // Measured on the raw slice, which is longer than what is left without markup.
    return quote.contentPreview.length >= PREVIEW_MAX_CHARS ? `${text}...` : text;
  }, [content, quote.contentPreview]);
  const Caret = open ? CaretUp : CaretDown;
  const quoted = (
    <>
      <AppText
        variant="footnote"
        weight="semibold"
        tone="secondary"
        numberOfLines={1}
        style={open ? styles.preview : styles.name}
      >
        {quote.senderName}
      </AppText>
      {open ? null : (
        <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.preview}>
          {preview}
        </AppText>
      )}
    </>
  );

  return (
    <View style={[styles.quote, { borderLeftColor: T.outline }]}>
      <View style={styles.head}>
        {onPress ? (
          <Touch
            style={styles.quoted}
            onPress={onPress}
            hitSlop={MESSAGE_LINE_SLOP}
            accessibilityLabel={`Go to the message from ${quote.senderName}`}
          >
            {quoted}
          </Touch>
        ) : (
          <View style={styles.quoted}>{quoted}</View>
        )}
        <Touch
          borderless
          onPress={toggle}
          hitSlop={CARET_SLOP}
          accessibilityLabel={open ? "Collapse quoted message" : "Read it here"}
          accessibilityState={{ expanded: open }}
        >
          <Caret size={CARET} color={T.textDim} />
        </Touch>
      </View>
      {open ? (
        <AppText variant="footnote" tone="secondary" style={styles.full}>
          {preview}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  quote: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    borderLeftWidth: 2,
    paddingLeft: 10,
    marginBottom: SPACE.xs,
  },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  quoted: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexShrink: 1 },
  // The name stays whole for as long as possible, the text gives way.
  name: { flexShrink: 0, maxWidth: "60%" },
  preview: { flexShrink: 1 },
  full: { marginTop: SPACE.xxs },
});
