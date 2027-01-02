import { Alert } from "react-native";
import { useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";

const QUESTIONS = {
  note: { title: "Discard this note?", text: "It is not saved yet.", leave: "Discard" },
  changes: { title: "Discard your changes?", text: "They are not saved yet.", leave: "Discard" },
  uploads: {
    title: "Leave without the files?",
    text: "They are not uploaded yet.",
    leave: "Leave",
  },
};

/**
 * Asks before a page goes away with something that is stored nowhere, whichever way back was taken.
 * While the text is `sending`, the page stays until the answer is there.
 */
export function useLeaveQuestion(
  lost: keyof typeof QUESTIONS | null,
  sending: boolean,
  onDiscard?: () => void,
): void {
  const navigation = useNavigation();
  usePreventRemove(lost !== null, ({ data }) => {
    const leave = () => navigation.dispatch(data.action);
    // The end of a session or a change of the organization resets the stack, and no page may
    // outlive that.
    if (data.action.type === "RESET" || lost === null) {
      leave();
      return;
    }
    if (sending) return;
    const question = QUESTIONS[lost];
    Alert.alert(question.title, question.text, [
      { text: "Keep editing", style: "cancel" },
      {
        text: question.leave,
        style: "destructive",
        onPress: () => {
          onDiscard?.();
          leave();
        },
      },
    ]);
  });
}
