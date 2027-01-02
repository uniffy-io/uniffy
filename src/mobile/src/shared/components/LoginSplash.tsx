import React, { useEffect, useRef, useState } from "react";
import { Image, Animated, Modal, Platform, StyleSheet } from "react-native";
import { Wordmark } from "@shared/components/Wordmark";
import { useModalTurn } from "@shared/hooks/useModalTurn";
import { BRAND } from "@theme/theme";

const COVER_IN = 250;
const LOGO_DELAY = 350;
const LOGO_FADE_IN = 700;
const HOLD = 1000;
const ROUTE_SETTLE = 350;
const REVEAL = 500;

type Props = {
  onReveal: () => void;
  onFinished: () => void;
};

// Mounted at the layout level, above the router, so it survives the route
// swap: the cover goes opaque, onReveal lets navigation happen underneath,
// then the cover dissolves over the destination screen.
export function LoginSplash({ onReveal, onFinished }: Props) {
  const [coverOpacity] = useState(() => new Animated.Value(0));
  const [logoOpacity] = useState(() => new Animated.Value(0));
  const { stage, modalProps } = useModalTurn(true);
  // Refs keep the latest callbacks without restarting the sequence on re-render.
  const onRevealRef = useRef(onReveal);
  const onFinishedRef = useRef(onFinished);

  useEffect(() => {
    onRevealRef.current = onReveal;
    onFinishedRef.current = onFinished;
  }, [onReveal, onFinished]);

  useEffect(() => {
    const native = Platform.OS !== "web";
    Animated.sequence([
      Animated.timing(coverOpacity, { toValue: 1, duration: COVER_IN, useNativeDriver: native }),
      Animated.delay(LOGO_DELAY),
      Animated.timing(logoOpacity, {
        toValue: 1,
        duration: LOGO_FADE_IN,
        useNativeDriver: native,
      }),
      Animated.delay(HOLD),
    ]).start(({ finished }) => {
      if (!finished) return;
      onRevealRef.current();
      Animated.sequence([
        Animated.delay(ROUTE_SETTLE),
        Animated.timing(coverOpacity, { toValue: 0, duration: REVEAL, useNativeDriver: native }),
      ]).start(({ finished: revealed }) => {
        if (revealed) onFinishedRef.current();
      });
    });
  }, [coverOpacity, logoOpacity]);

  if (stage === "hidden") return null;

  return (
    // A Modal has a window of its own, so it also covers a sheet that is still open. On iOS it
    // waits for that one.
    <Modal
      {...modalProps}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {}}
    >
      <Animated.View style={[styles.container, { opacity: coverOpacity }]}>
        <Animated.View style={[styles.logoWrapper, { opacity: logoOpacity }]}>
          <Image
            source={require("../../../assets/images/uniffy-logo.png")}
            style={styles.logo}
            resizeMode="contain"
          />
          <Wordmark size={32} tone="brand" />
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND.midnight,
  },
  logoWrapper: {
    alignItems: "center",
  },
  logo: {
    width: 96,
    height: 96,
    marginBottom: 12,
  },
});
