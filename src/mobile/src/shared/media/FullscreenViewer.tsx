import React, { useEffect } from "react";
import {
  ActivityIndicator,
  Modal,
  StatusBar,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { WebView } from "react-native-webview";
import { X } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { FADE_REMOVAL_MS, useModalTurn } from "@shared/hooks/useModalTurn";
import { useWindowInsets } from "@shared/navigation/windowInsets";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const DOUBLE_TAP_SCALE = 2;
const MAX_SCALE = 6;
// A picture at its normal size closes when it is dragged this far or thrown this fast.
const CLOSE_DISTANCE = 120;
const CLOSE_VELOCITY = 900;
const TARGET = perPlatform(TOUCH);
const FADE_BELOW_BAR = 32;

type FullscreenKind = "image" | "pdf";

export function FullscreenViewer({
  visible,
  onClose,
  title,
  uri,
  headers,
  kind,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  uri: string;
  headers?: Record<string, string>;
  kind: FullscreenKind;
}) {
  const insets = useWindowInsets();
  const { slot, stage, modalProps } = useModalTurn(visible, FADE_REMOVAL_MS);
  useEffect(() => {
    if (stage === "leaving") slot.contentLeft();
  }, [slot, stage]);
  if (stage === "hidden") return null;

  return (
    <Modal
      {...modalProps}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.root}>
        <StatusBar hidden />
        {kind === "image" ? (
          <ZoomableImage uri={uri} headers={headers} title={title} onClose={onClose} />
        ) : (
          // Authenticated bytes stay out of the WebView's disk cache.
          <WebView
            source={{ uri, headers }}
            style={styles.web}
            cacheEnabled={false}
            cacheMode="LOAD_NO_CACHE"
            originWhitelist={["*"]}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.loading}>
                <ActivityIndicator color="white" accessibilityLabel="Loading" />
              </View>
            )}
          />
        )}
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(0,0,0,0.7)", "rgba(0,0,0,0.45)", "rgba(0,0,0,0)"]}
          locations={[0, 0.5, 1]}
          style={[styles.fade, { height: insets.top + TARGET + FADE_BELOW_BAR }]}
        />
        <View style={[styles.bar, { paddingTop: insets.top }]} pointerEvents="box-none">
          <Touch
            borderless
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={styles.close}
            testID="fullscreen-close"
          >
            <X size={24} color="white" />
          </Touch>
          <AppText
            variant="headline"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={styles.title}
          >
            {title}
          </AppText>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

function ZoomableImage({
  uri,
  headers,
  title,
  onClose,
}: {
  uri: string;
  headers?: Record<string, string>;
  title: string;
  onClose: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);

  const settle = () => {
    "worklet";
    scale.value = withTiming(1);
    tx.value = withTiming(0);
    ty.value = withTiming(0);
    savedScale.value = 1;
    savedTx.value = 0;
    savedTy.value = 0;
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = Math.min(MAX_SCALE, Math.max(1, savedScale.value * e.scale));
    })
    .onEnd(() => {
      if (scale.value <= 1) settle();
      else savedScale.value = scale.value;
    });

  const pan = Gesture.Pan()
    .onUpdate((e) => {
      tx.value = savedTx.value + e.translationX;
      ty.value = savedTy.value + e.translationY;
    })
    .onEnd((e) => {
      if (scale.value <= 1) {
        const thrown = e.translationY > 0 && e.velocityY > CLOSE_VELOCITY;
        if (e.translationY > CLOSE_DISTANCE || thrown) runOnJS(onClose)();
        else settle();
        return;
      }
      // A zoomed picture stops at its own edge instead of leaving the screen.
      const maxX = (width * (scale.value - 1)) / 2;
      const maxY = (height * (scale.value - 1)) / 2;
      savedTx.value = Math.min(maxX, Math.max(-maxX, tx.value));
      savedTy.value = Math.min(maxY, Math.max(-maxY, ty.value));
      tx.value = withTiming(savedTx.value);
      ty.value = withTiming(savedTy.value);
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (scale.value > 1) {
        settle();
      } else {
        scale.value = withTiming(DOUBLE_TAP_SCALE);
        savedScale.value = DOUBLE_TAP_SCALE;
      }
    });

  const composed = Gesture.Simultaneous(pinch, Gesture.Simultaneous(pan, doubleTap));

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  return (
    <GestureDetector gesture={composed}>
      <Animated.View style={[styles.fill, animatedStyle]}>
        <Image
          source={{ uri, headers }}
          cachePolicy="memory"
          style={styles.fill}
          contentFit="contain"
          transition={120}
          accessibilityLabel={title}
        />
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "black" },
  fill: { flex: 1, width: "100%" },
  web: { flex: 1, backgroundColor: "black" },
  loading: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "black",
  },
  fade: { position: "absolute", top: 0, left: 0, right: 0 },
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingLeft: SPACE.xs,
    paddingRight: GUTTER,
  },
  close: { width: TARGET, height: TARGET, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, color: "white" },
});
