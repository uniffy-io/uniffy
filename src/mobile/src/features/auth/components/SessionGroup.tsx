import React from "react";
import { SignOut, Trash } from "phosphor-react-native";
import { router, type Href } from "expo-router";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";

/** The two ways out of an account. */
export function SessionGroup({
  onSignOut,
  signingOut,
}: {
  onSignOut: () => void;
  signingOut: boolean;
}) {
  return (
    <ListGroup>
      <ListRow
        icon={SignOut}
        title={signingOut ? "Signing out..." : "Sign out"}
        destructive
        disabled={signingOut}
        onPress={onSignOut}
      />
      <ListRow
        icon={Trash}
        title="Delete account"
        destructive
        disabled={signingOut}
        chevron
        onPress={() => router.push("/you/delete-account" as Href)}
      />
    </ListGroup>
  );
}
