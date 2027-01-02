import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { eventDisplayState, eventTimeLabel } from "@features/calendar/eventDisplay";
import type { EventDisplayState } from "@features/calendar/eventDisplay";
import { readableTint } from "@theme/contrast";
import type { ThemeColors } from "@theme/theme";

type EventLook = EventDisplayState & {
  /** A call runs in the channel of this event. */
  live: boolean;
  time: string;
  fill: string;
  bar: string;
  titleInk: string;
  spoken: string;
};

/** One style for an event on every surface: a tint of its calendar with a bar in its full color. */
export function eventLook(
  event: SerializedEvent,
  color: string,
  liveChannelIds: ReadonlySet<string>,
  colors: ThemeColors & { isDark: boolean },
  conflict = false,
): EventLook {
  const display = eventDisplayState(event);
  const live =
    !!event.channelId &&
    liveChannelIds.has(event.channelId) &&
    !display.cancelled &&
    !display.detailsHidden;
  const time = eventTimeLabel(event);
  const quiet = display.cancelled || display.tentative;
  return {
    ...display,
    live,
    time,
    fill: display.free ? colors.surface : readableTint(color, colors).bg,
    bar: color,
    titleInk: quiet ? colors.textDim : colors.text,
    spoken: [
      display.title,
      time,
      event.location,
      display.cancelled && "Cancelled",
      display.tentative && "Tentative",
      display.outOfOffice && "Out of office",
      live && "Call is live",
      conflict && "Overlaps with another event",
    ]
      .filter(Boolean)
      .join(", "),
  };
}
