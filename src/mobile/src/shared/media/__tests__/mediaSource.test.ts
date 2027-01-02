import { describe, expect, it, vi } from "vitest";
import { pictureRequest, posterRequest, streamRequest } from "@shared/media/mediaRequest";
import { mediaSource, ownFileId } from "@shared/media/mediaSource";

const SERVER = "https://app.example.com";
const ORG = "019c55b5-0000-7220-a489-ca74c6b29dcb";
const FILE = "019c55b5-0d69-7220-a489-ca74c6b29dcb";
const LOGIN = { Cookie: "uniffy_asset=secret" };

vi.mock("@core/auth/assetAuth", () => ({ assetAuthHeaders: () => LOGIN }));
vi.mock("@core/config/serverUrl", () => ({ getApiBaseUrl: () => `${SERVER}/api` }));

describe("ownFileId", () => {
  it.each([
    `/api/files/${ORG}/${FILE}`,
    `/api/media/${ORG}/${FILE}`,
    `/media-stream/${ORG}/${FILE}`,
    `${SERVER}/api/files/${ORG}/${FILE}?v=2`,
  ])("finds the file of %s", (address) => {
    expect(ownFileId(address, SERVER)).toBe(FILE);
  });

  it.each([
    `https://other.example.com/api/files/${ORG}/${FILE}`,
    `//other.example.com/api/files/${ORG}/${FILE}`,
    `/api/files/${ORG}/../../settings`,
    "uploading:1",
    "",
  ])("knows that %j is not one", (address) => {
    expect(ownFileId(address, SERVER)).toBeNull();
  });
});

describe("the login", () => {
  const requests = (address: string) => {
    const source = mediaSource(address, SERVER);
    return source ? [pictureRequest(source), streamRequest(source), streamRequest(source, 2)] : [];
  };

  it.each([
    `https://evil.example/api/files/${ORG}/${FILE}`,
    `//evil.example/api/media/${ORG}/${FILE}`,
    `\\\\evil.example/api/media/${ORG}/${FILE}`,
    `https://app.example.com@evil.example/api/files/${ORG}/${FILE}`,
    `https://app.example.com.evil.example/api/files/${ORG}/${FILE}`,
    `https://app.example.com:8443/api/files/${ORG}/${FILE}`,
    `https://evil.example/#${SERVER}/api/files/${ORG}/${FILE}`,
    `${SERVER}/redirect?to=https://evil.example/api/files/${ORG}/${FILE}`,
    `${SERVER}/api/files/${ORG}/../../redirect`,
    `${SERVER}/api/files/..%2f..%2fredirect/${FILE}`,
    "https://evil.example/picture.png",
  ])("stays away from %s", (address) => {
    for (const request of requests(address)) expect(request).not.toHaveProperty("headers");
  });

  // A server answers these three routes itself. Anything else of an address could make it send the
  // phone, and the headers with it, to another one.
  it.each([
    `/api/files/${ORG}/${FILE}?next=https://evil.example`,
    `/api/files/${ORG}/${FILE}/redirect#https://evil.example`,
    `https://someone:word@app.example.com/api/media/${ORG}/${FILE}`,
    `/media-stream/${ORG}/${FILE}`,
  ])("takes nothing but the ids out of %s", (address) => {
    expect(requests(address)).toEqual([
      { uri: `${SERVER}/api/files/${ORG}/${FILE}`, headers: LOGIN },
      { uri: `${SERVER}/api/media/${ORG}/${FILE}`, headers: LOGIN },
      { uri: `${SERVER}/api/media/${ORG}/${FILE}/playback/2`, headers: LOGIN },
    ]);
  });

  it("goes along for the first picture of an own video", () => {
    expect(posterRequest({ organizationId: ORG, fileId: FILE }, 4)).toEqual({
      uri: `${SERVER}/api/thumbnails/${ORG}/${FILE}?v=4`,
      headers: LOGIN,
    });
  });
});

describe("other servers", () => {
  it("load over https only", () => {
    expect(mediaSource("https://example.com/a.png", SERVER)).toEqual({
      uri: "https://example.com/a.png",
    });
    expect(mediaSource("//example.com/a.png", SERVER)).toEqual({
      uri: "https://example.com/a.png",
    });
    expect(mediaSource("http://example.com/a.png", SERVER)).toBeNull();
  });

  it.each(["file:///data/secret.png", "content://media/1", "intent://scan", "uploading:1"])(
    "refuses %s",
    (address) => {
      expect(mediaSource(address, SERVER)).toBeNull();
    },
  );

  it("shows a picture that stands in the text itself", () => {
    const address = "data:image/png;base64,iVBORw0KGgo=";
    expect(mediaSource(address, SERVER)).toEqual({ uri: address });
    expect(mediaSource("data:text/html;base64,PGI+", SERVER)).toBeNull();
  });
});
