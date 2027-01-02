import React, { useMemo } from "react";
import { ImageSquare, MusicNotes, VideoCamera } from "phosphor-react-native";
import { getServerUrl } from "@core/config/serverUrl";
import { useMarkdownLook } from "@shared/markdown/markdownLook";
import { mediaName } from "@shared/markdown/markdownTree";
import type { Media } from "@shared/markdown/markdownTree";
import { openLink } from "@shared/markdown/openLink";
import { MediaNotice } from "@shared/media/MediaNotice";
import { mediaSource } from "@shared/media/mediaSource";
import { PictureBlock } from "@shared/media/PictureBlock";
import { SoundBlock } from "@shared/media/SoundBlock";
import { VideoBlock } from "@shared/media/VideoBlock";

const ICONS = { picture: ImageSquare, video: VideoCamera, audio: MusicNotes };

/** A picture, video or sound of a text. */
export function MediaBlock({ media }: { media: Media }) {
  const { density } = useMarkdownLook();
  const { kind, url } = media;
  const name = mediaName(media);
  const source = useMemo(() => mediaSource(url, getServerUrl()), [url]);
  if (!source) {
    return (
      <MediaNotice
        icon={ICONS[kind]}
        name={name}
        text="This address is not safe to load here"
        action={/^https?:/i.test(url) ? { label: "Open", onPress: () => openLink(url) } : undefined}
      />
    );
  }
  switch (kind) {
    case "picture":
      return (
        <PictureBlock
          source={source}
          name={name}
          caption={media.caption}
          scale={media.scale}
          density={density}
        />
      );
    case "video":
      return <VideoBlock source={source} name={name} density={density} />;
    case "audio":
      return <SoundBlock source={source} name={name} />;
  }
}
