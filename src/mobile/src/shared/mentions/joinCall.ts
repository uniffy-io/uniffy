import { createContext, useContext } from "react";

type EventCall = { channelId: string; calendarEventId: string; channelName: string };

/** Filled by the calls feature, which knows how to join. */
export const JoinCallContext = createContext<((call: EventCall) => void) | null>(null);

export const useJoinCall = () => useContext(JoinCallContext);
