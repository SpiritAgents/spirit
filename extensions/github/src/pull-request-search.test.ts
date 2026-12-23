import { describe, expect, it, vi } from "vitest";

import { withGitHubRequest } from "./github-fetch.js";
import {
  parsePullRequestItemId,
  searchPullRequests,
  type GitHubPullRequestSearchRequest,
} from "./pull-request-search.js";

type Node = Record<string, unknown> | null;

const pullRequest = (
  id: string,
  title: string,
  { state = "OPEN", isDraft = false }: { state?: string; isDraft?: boolean } = {},
): Node => {
  const { owner, repo, number } = parsePullRequestItemId(id);
  return { number, title, state, isDraft, repository: { nameWithOwner: `${owner}/${repo}` } };
};
const page = (nodes: Node[], endCursor: string | null = null) => ({
  nodes,
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
});

async function search(request: Partial<GitHubPullRequestSearchRequest>, response: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(response));
  const result = await withGitHubRequest(
    { fetch, signal: new AbortController().signal, refreshAccessToken: async () => undefined },
    () =>
      searchPullRequests("token", {
        query: "",
        scope: "tab",
        repository: { owner: "example", repo: "project" },
        ...request,
      }),
  );
  const { variables } = JSON.parse(String(fetch.mock.calls[0]![1]!.body)) as {
    variables: Record<string, unknown>;
  };
  return { result, variables };
}

const ids = ({ result }: Awaited<ReturnType<typeof search>>) =>
  result.groups.map(({ name, items }) => [name, ...items.map(({ id }) => id)]);

describe("pull request search", () => {
  it("lists open pull requests by repository, starting with the one in view", async () => {
    const listed = await search(
      { cursor: "first" },
      {
        data: {
          found: page(
            [
              pullRequest("other/tool#7", "Elsewhere", { isDraft: true }),
              pullRequest("example/project#2", "Newer"),
              pullRequest("example/project#1", "Older"),
              {},
              null,
            ],
            "second",
          ),
        },
      },
    );
    expect(listed.variables).toMatchObject({
      found:
        "is:pr (repo:example/project OR involves:@me OR reviewed-by:@me) is:open sort:updated-desc",
      cursor: "first",
      typing: false,
    });
    expect(ids(listed)).toEqual([
      ["example/project", "example/project#2", "example/project#1"],
      ["other/tool", "other/tool#7"],
    ]);
    expect(listed.result.cursor).toBe("second");
    expect(listed.result.groups[1]!.items[0]).toEqual({
      id: "other/tool#7",
      title: "Elsewhere",
      label: "#7",
      icon: { type: "spirit", name: "pull-request-draft" },
    });
  });

  it("puts one flat list with repository names in All", async () => {
    const nodes = [1, 2, 3, 4, 5, 6].map((n) => pullRequest(`example/project#${n}`, `PR ${n}`));
    const listed = await search(
      { scope: "all", repository: null },
      { data: { found: page(nodes, "more") } },
    );
    expect(listed.variables).toMatchObject({
      found: "is:pr (involves:@me OR reviewed-by:@me) is:open sort:updated-desc",
      size: 5,
    });
    expect(listed.result.groups).toHaveLength(1);
    expect(listed.result.groups[0]!.items).toHaveLength(5);
    expect(listed.result.groups[0]!.items[0]!.label).toBe("example/project #1");
    expect(listed.result).not.toHaveProperty("cursor");
  });

  it("finds pull requests in any state, and open ones by part of a word", async () => {
    const listed = await search(
      { query: "migr" },
      {
        data: {
          open: page([
            pullRequest("example/project#1", "Migrate the picker"),
            pullRequest("example/project#2", "Unrelated"),
          ]),
          found: page([
            pullRequest("example/project#3", "Merged", { state: "MERGED" }),
            pullRequest("example/project#1", "Migrate the picker"),
            pullRequest("example/project#4", "Closed", { state: "CLOSED", isDraft: true }),
          ]),
        },
      },
    );
    expect(listed.result.groups[0]!.items.map(({ id, icon }) => [id, icon])).toEqual([
      ["example/project#1", { type: "spirit", name: "pull-request" }],
      ["example/project#3", { type: "spirit", name: "git-merge" }],
      ["example/project#4", { type: "spirit", name: "pull-request-closed" }],
    ]);
  });

  it.each([
    ["fix(web): gate", "(fix web : gate)"],
    ["a OR b", "(a OR b)"],
    ['"exact words" "unfin', '("exact words"  unfin)'],
  ])("keeps %s inside the searched repositories", async (query, terms) => {
    const { variables } = await search({ query }, { data: { open: page([]), found: page([]) } });
    expect(variables.found).toBe(
      `is:pr (repo:example/project OR involves:@me OR reviewed-by:@me) ${terms}`,
    );
  });

  it("opens a pasted pull request URL and accepts a missing one", async () => {
    const query = "https://github.com/other/tool/pull/7/files";
    const found = await search(
      { query },
      { data: { repository: { pullRequest: pullRequest("other/tool#7", "Elsewhere") } } },
    );
    expect(found.variables).toEqual({ owner: "other", repo: "tool", number: 7 });
    expect(ids(found)).toEqual([["other/tool", "other/tool#7"]]);
    const missing = await search(
      { query },
      { data: { repository: null }, errors: [{ message: "Could not resolve to a Repository" }] },
    );
    expect(missing.result.groups).toEqual([]);
  });

  it("keeps readable results when GitHub withholds others", async () => {
    const errors = [{ message: "Resource protected by organization SAML enforcement." }];
    const listed = await search(
      {},
      { data: { found: page([pullRequest("example/project#1", "Readable"), null]) }, errors },
    );
    expect(ids(listed)).toEqual([["example/project", "example/project#1"]]);
    await expect(search({}, { data: { found: null }, errors })).rejects.toThrow(/no pull requests/);
    await expect(search({}, { data: null, errors })).rejects.toThrow(/SAML/);
  });
});
