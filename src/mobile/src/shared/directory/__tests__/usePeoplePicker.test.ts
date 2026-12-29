import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePeoplePicker } from "@shared/directory/usePeoplePicker";

const api = vi.hoisted(() => ({ listCollaborators: vi.fn(), listGroups: vi.fn() }));
vi.mock("@shared/directory/directoryApi", () => ({ directoryApi: api }));
vi.mock("@core/providers/AuthContext", () => ({
  useAuth: () => ({ organizationId: "org", user: { id: "me" }, isAuthenticated: true }),
}));

type Options = Parameters<typeof usePeoplePicker>[0];

let client = new QueryClient();
let shown: ReturnType<typeof usePeoplePicker>;
const report = (picker: typeof shown) => {
  shown = picker;
};

function Picker({ options, onRender }: { options: Options; onRender: typeof report }) {
  onRender(usePeoplePicker(options));
  return null;
}

/** Effects do not run on the server, so this fetches what a mounted picker would. */
async function open(options: Partial<Options>) {
  const all = { query: "", includeGroups: false, enabled: true, ...options };
  const draw = () =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(Picker, { options: all, onRender: report }),
      ),
    );
  draw();
  for (const query of client.getQueryCache().getAll()) {
    if (!query.isDisabled() || query.state.data === undefined) await query.fetch();
  }
  draw();
}

const person = (userId: string) => ({ member: { userId, displayName: userId, email: "" } });
const ids = () => shown.results.map((subject) => subject.id);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.listGroups.mockReset().mockResolvedValue({ groups: [] });
  api.listCollaborators.mockReset().mockImplementation(async ({ query, excludeUserIds = [] }) => ({
    collaborators: (query ? ["member", "stranger"] : ["member", "colleague"])
      .filter((id) => !excludeUserIds.includes(id))
      .map(person),
  }));
});

describe("usePeoplePicker", () => {
  it("does not suggest people who are already in", async () => {
    await open({ notSuggested: ["member"] });
    expect(ids()).toEqual(["colleague"]);
  });

  it("finds them in a search, so a match never looks like nobody", async () => {
    await open({ query: "m", notSuggested: ["member"] });
    expect(ids()).toEqual(["member", "stranger"]);
  });

  it("names no more people to leave out than the server accepts", async () => {
    await open({ notSuggested: Array.from({ length: 250 }, (_, n) => `user-${n}`) });
    expect(api.listCollaborators.mock.calls[0][0].excludeUserIds).toHaveLength(100);
  });
});
