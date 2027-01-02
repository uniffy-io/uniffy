import { useContext } from "react";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { isIOS } from "@theme/platform";

/**
 * Height of the header over the content: the transparent bar of iOS. Elsewhere the header takes
 * its own room. For canvases, whose scroll views cannot get it from the system.
 */
export function useHeaderInset(): number {
  const height = useContext(HeaderHeightContext) ?? 0;
  return isIOS ? height : 0;
}
