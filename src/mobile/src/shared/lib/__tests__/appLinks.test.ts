import { describe, expect, it } from "vitest";
import { appPathForLink } from "@shared/lib/appLinks";

const SERVER = "https://acme.uniffy.io";

describe("appPathForLink", () => {
  it("opens a web view link on the project screen with the view", () => {
    expect(appPathForLink(`${SERVER}/projects/p1?view=view_abc`, SERVER)).toBe(
      "/projects/p1?view=view_abc",
    );
  });

  it("takes app scheme links and bare paths", () => {
    expect(appPathForLink("uniffy://projects/p1?view=v", SERVER)).toBe("/projects/p1?view=v");
    expect(appPathForLink("/projects/p1", SERVER)).toBe("/projects/p1");
  });

  it("opens calendar links without routing them as events", () => {
    expect(appPathForLink(`${SERVER}/calendar?calendar=c1`, SERVER)).toBe("/calendar?calendar=c1");
    expect(appPathForLink("uniffy://calendar?calendar=c1", SERVER)).toBe("/calendar?calendar=c1");
  });

  it("opens invitations with their code", () => {
    expect(appPathForLink(`${SERVER}/auth/accept-invite?token=a%2Bb`, SERVER)).toBe(
      "/accept-invite?token=a%2Bb",
    );
    expect(appPathForLink("uniffy://accept-invite?token=abc", SERVER)).toBe(
      "/accept-invite?token=abc",
    );
    expect(appPathForLink("uniffy://accept-invite", SERVER)).toBe("/accept-invite");
    expect(appPathForLink("https://example.com/auth/accept-invite?token=abc", SERVER)).toBeNull();
  });

  it("opens items by their id", () => {
    const id = "0e8f1b9e-6f0a-4a53-9c1f-0d5f3b1f2a77";
    for (const path of [
      `/notes/${id}`,
      `/files/${id}`,
      `/chat/${id}`,
      `/projects/task/${id}`,
      `/calendar/${id}`,
      `/calendar/${id}__occurrence__2027-01-05`,
    ]) {
      expect(appPathForLink(`${SERVER}${path}`, SERVER)).toBe(path);
      expect(appPathForLink(`uniffy:/${path}`, SERVER)).toBe(path);
    }
    expect(appPathForLink(`${SERVER}/chat/${id}?call=join`, SERVER)).toBe(`/chat/${id}?call=join`);
    expect(appPathForLink(`${SERVER}/chat/${id}#${id}`, SERVER)).toBe(`/chat/${id}?message=${id}`);
    expect(appPathForLink(`${SERVER}/chat/${id}#top`, SERVER)).toBe(`/chat/${id}`);
    expect(appPathForLink(`${SERVER}/notes/graph`, SERVER)).toBeNull();
    expect(appPathForLink(`${SERVER}/files/trash`, SERVER)).toBeNull();
  });

  it("opens the list of a domain, and a folder of files", () => {
    for (const path of ["/notes", "/chat", "/files", "/projects", "/notifications"]) {
      expect(appPathForLink(`${SERVER}${path}/`, SERVER)).toBe(path);
      expect(appPathForLink(`uniffy:/${path}`, SERVER)).toBe(path);
    }
    expect(appPathForLink(`${SERVER}/files?folder=f1`, SERVER)).toBe("/files?folder=f1");
    expect(appPathForLink(`${SERVER}/chat?folder=f1`, SERVER)).toBe("/chat");
  });

  it("leaves links to other hosts and unknown paths alone", () => {
    expect(appPathForLink("https://example.com/projects/p1", SERVER)).toBeNull();
    expect(appPathForLink(`${SERVER}/notes/n1`, SERVER)).toBeNull();
    expect(appPathForLink(`${SERVER}/projects/p1/settings`, SERVER)).toBeNull();
    expect(appPathForLink("not a url at all", "not an origin")).toBeNull();
  });
});
