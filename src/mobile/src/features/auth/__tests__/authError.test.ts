import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { authErrorMessage, serverProblem } from "@features/auth/authError";

describe("serverProblem", () => {
  const unsent = (text: string) =>
    serverProblem(ConnectError.from(new Error(text), Code.Internal), "http://acme.io:8080");

  it("asks for https when the phone refuses plain http", () => {
    const https =
      "This app connects over https only. Use an https address, or set up https on the server.";
    expect(
      unsent(
        "fetch failed: java.net.UnknownServiceException: CLEARTEXT communication to acme.io not permitted by network security policy",
      ),
    ).toBe(https);
    expect(
      unsent(
        "fetch failed: The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.",
      ),
    ).toBe(https);
  });

  it("asks for a certificate the phone trusts", () => {
    const certificate =
      "No secure connection to acme.io:8080. The server needs https with a valid certificate.";
    for (const text of [
      "Trust anchor for certification path not found.",
      "Unable to parse TLS packet header",
      "An SSL error has occurred and a secure connection to the server cannot be made.",
    ])
      expect(unsent(text)).toBe(certificate);
  });

  it("names an address nothing answers at", () => {
    const silent = "Could not reach acme.io:8080. Check the address and your connection.";
    expect(unsent('Unable to resolve host "acme.io"')).toBe(silent);
    for (const late of [
      new ConnectError("the operation timed out", Code.DeadlineExceeded),
      new ConnectError("This operation was aborted", Code.Canceled),
    ])
      expect(serverProblem(late, "http://acme.io:8080")).toBe(silent);
  });

  it("does not read the name of the host as a reason", () => {
    const error = ConnectError.from(
      new Error('Unable to resolve host "tls.acme.io"'),
      Code.Internal,
    );
    expect(serverProblem(error, "https://tls.acme.io")).toBe(
      "Could not reach tls.acme.io. Check the address and your connection.",
    );
  });

  it("tells another server from ours", () => {
    const stranger = "There is no Uniffy server at acme.io. Check the address.";
    for (const error of [
      new ConnectError("HTTP 404", Code.Unimplemented),
      new ConnectError("HTTP 405", Code.Unknown),
      new ConnectError("HTTP 501", Code.Unknown),
      new ConnectError("unsupported content type text/html", Code.Unknown),
      new ConnectError("", Code.Unauthenticated),
      new ConnectError("Not found", Code.Unimplemented),
    ])
      expect(serverProblem(error, "https://acme.io")).toBe(stranger);
  });

  it("blames the server and not the address for a gateway without one behind it", () => {
    expect(serverProblem(new ConnectError("HTTP 502", Code.Unavailable), "https://acme.io")).toBe(
      "Something went wrong on the server. Try again.",
    );
  });

  it("is silent when a Uniffy server answered", () => {
    const refusal = new ConnectError("Invalid email or password", Code.Unauthenticated);
    expect(serverProblem(refusal, "https://acme.io")).toBeUndefined();
  });
});

describe("authErrorMessage", () => {
  it("shows a refusal the way the server wrote it", () => {
    const refusal = new ConnectError("Invalid email or password", Code.Unauthenticated);
    expect(authErrorMessage(refusal)).toBe("Invalid email or password");
  });

  it("drops the technical start of a refusal", () => {
    const field = new ConnectError(
      "Validation error on 'password': must be at least 8 characters",
      Code.InvalidArgument,
    );
    expect(authErrorMessage(field)).toBe("Must be at least 8 characters");
    const session = new ConnectError("Authentication failed: Token expired", Code.Unauthenticated);
    expect(authErrorMessage(session)).toBe("Token expired");
  });

  it("says when no server answered", () => {
    const silent = ConnectError.from(new TypeError("Network request failed"), Code.Internal);
    expect(authErrorMessage(silent)).toBe("Could not reach the server. Check your connection.");
    expect(authErrorMessage(silent, "https://acme.io")).toBe(
      "Could not reach acme.io. Check the address and your connection.",
    );
  });

  it("keeps a refusal of a server that was just chosen", () => {
    const refusal = new ConnectError("Invalid email or password", Code.Unauthenticated);
    expect(authErrorMessage(refusal, "https://acme.io")).toBe("Invalid email or password");
  });

  it("hides internals", () => {
    expect(authErrorMessage(new ConnectError("Internal server error", Code.Internal))).toBe(
      "Something went wrong on the server. Try again.",
    );
    expect(authErrorMessage(new Error("undefined is not a function"))).toBe(
      "Something went wrong. Try again.",
    );
  });
});
