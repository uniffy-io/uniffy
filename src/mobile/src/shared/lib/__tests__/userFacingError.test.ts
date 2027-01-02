import { Code, ConnectError } from "@connectrpc/connect";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, expect, it } from "vitest";
import { OFFLINE_MESSAGE } from "@core/api/offline";
import { userFacingError } from "@shared/lib/userFacingError";

afterEach(() => onlineManager.setOnline(true));

const refused = new ConnectError("Validation error on 'name': Too long", Code.InvalidArgument);
const lost = new ConnectError("Network request failed", Code.Unavailable);

it("shows what the server wrote for the reader, and nothing else of a failure", () => {
  expect(userFacingError(refused, "Not saved.")).toBe("Too long");
  expect(userFacingError(lost, "Not saved.")).toBe("Not saved.");
});

it("names a missing network when a request failed, and not when the phone did", () => {
  onlineManager.setOnline(false);
  expect(userFacingError(lost, "Not saved.")).toBe(OFFLINE_MESSAGE);
  expect(userFacingError(new Error("disk is full"), "Not stored.")).toBe("Not stored.");
});
