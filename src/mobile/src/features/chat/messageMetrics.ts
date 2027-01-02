import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";
import { TYPE } from "@theme/typography";

export const MESSAGE_AVATAR = 36;
/** Height of reactions and the thread line under a message. */
export const MESSAGE_CHIP_HEIGHT = 32;
export const MESSAGE_CHIP_SLOP = (perPlatform(TOUCH) - MESSAGE_CHIP_HEIGHT) / 2;
/**
 * Target of a small line in a message. It grows upwards, since the text below the line lies on top
 * of it and would take the touch.
 */
export const MESSAGE_LINE_SLOP = {
  top: perPlatform(TOUCH) - TYPE.footnote.lineHeight - SPACE.xs,
  bottom: SPACE.xs,
};
