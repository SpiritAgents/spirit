import { test } from "vitest";
import assert from "node:assert/strict";

import {
  enrichConversationCommitAuthors,
  groupReviewCommentsIntoThreads,
  mapTimelineEventToConversationItem,
  mergePullRequestConversationItems,
} from "./conversation.js";

test("mapTimelineEventToConversationItem maps committed event from issue timeline shape", () => {
  const item = mapTimelineEventToConversationItem({
    sha: "3fc54ae2102e42ec0adc877fac601e6a517b117f",
    html_url:
      "https://github.com/SpiritAgents/spirit/commit/3fc54ae2102e42ec0adc877fac601e6a517b117f",
    author: {
      name: "Yu",
      email: "332389783+yureDesign@users.noreply.github.com",
      date: "2026-06-10T03:40:34Z",
    },
    message:
      "feat(desktop): open menu from slash token at cursor\n\nBased on composer cursor detection",
    event: "committed",
  });

  assert.equal(item?.kind, "commit");
  if (item?.kind !== "commit") {
    return;
  }
  assert.equal(item.createdAt, "2026-06-10T03:40:34Z");
  assert.equal(item.subject, "feat(desktop): open menu from slash token at cursor");
  assert.equal(item.sha, "3fc54ae2102e42ec0adc877fac601e6a517b117f");
  assert.equal(item.authorLogin, "yureDesign");
  assert.equal(item.avatarUrl, "https://github.com/yureDesign.png?size=40");
});

test("mapTimelineEventToConversationItem maps review event with submitted_at only", () => {
  const item = mapTimelineEventToConversationItem({
    id: 4464571196,
    event: "reviewed",
    state: "commented",
    submitted_at: "2026-06-10T04:44:53Z",
    user: {
      login: "github-actions[bot]",
      avatar_url: "https://avatars.githubusercontent.com/u/9919?v=4",
    },
    body: "✅ Automated review found no new issues.",
    html_url: "https://github.com/SpiritAgents/spirit/pull/100#pullrequestreview-4464571196",
  });

  assert.equal(item?.kind, "review");
  if (item?.kind !== "review") {
    return;
  }
  assert.equal(item.createdAt, "2026-06-10T04:44:53Z");
  assert.equal(item.authorLogin, "github-actions[bot]");
  assert.equal(item.state, "COMMENTED");
  assert.match(item.body ?? "", /Automated review found no new issues/);
});

test("mapTimelineEventToConversationItem maps committed event without created_at", () => {
  const item = mapTimelineEventToConversationItem({
    event: "committed",
    commit: {
      sha: "abc123",
      html_url: "https://github.com/octocat/Hello-World/commit/abc123",
      message: "Fix login bug",
      author: { name: "Octocat", date: "2024-01-02T10:00:00Z" },
    },
  });

  assert.equal(item?.kind, "commit");
  if (item?.kind !== "commit") {
    return;
  }
  assert.equal(item.createdAt, "2024-01-02T10:00:00Z");
});

test("groupReviewCommentsIntoThreads groups replies under root comment", () => {
  const threads = groupReviewCommentsIntoThreads([
    {
      id: 100,
      body: "Why this change?",
      path: "src/app.ts",
      diff_hunk: "@@ -1 +1 @@",
      line: 12,
      created_at: "2024-01-05T10:00:00Z",
      html_url: "https://github.com/octocat/Hello-World/pull/1#discussion_r100",
      user: { login: "octocat", avatar_url: "https://github.com/octocat.png" },
    },
    {
      id: 101,
      in_reply_to_id: 100,
      body: "Because auth broke.",
      path: "src/app.ts",
      diff_hunk: "@@ -1 +1 @@",
      line: 12,
      created_at: "2024-01-05T11:00:00Z",
      html_url: "https://github.com/octocat/Hello-World/pull/1#discussion_r101",
      user: { login: "octocat", avatar_url: "https://github.com/octocat.png" },
    },
  ]);

  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.kind, "reviewThread");
  assert.equal(threads[0]?.comments.length, 2);
  assert.equal(threads[0]?.comments[0]?.body, "Why this change?");
  assert.equal(threads[0]?.comments[1]?.body, "Because auth broke.");
});

test("enrichConversationCommitAuthors replaces timeline fallback with pull commits author", () => {
  const timelineItem = mapTimelineEventToConversationItem({
    sha: "b40b5d065d1dafe791397c7ed4538a1eb7527a34",
    html_url:
      "https://github.com/SpiritAgents/spirit/commit/b40b5d065d1dafe791397c7ed4538a1eb7527a34",
    author: { name: "Commit Bot", email: "bot@example.com", date: "2026-06-13T10:17:52Z" },
    message: "fix(desktop): fix compact count display near 1M tokens",
    event: "committed",
  });

  assert.equal(timelineItem?.kind, "commit");
  if (timelineItem?.kind !== "commit") {
    return;
  }
  assert.equal(timelineItem.authorLogin, "Commit Bot");
  assert.equal(timelineItem.avatarUrl, "");

  const enriched = enrichConversationCommitAuthors(
    [timelineItem],
    [
      {
        sha: "b40b5d065d1dafe791397c7ed4538a1eb7527a34",
        subject: "fix(desktop): fix compact count display near 1M tokens",
        authorLogin: "commit-bot",
        avatarUrl: "https://avatars.githubusercontent.com/u/199161495?v=4",
        createdAt: "2026-06-13T10:17:52Z",
      },
    ],
  );

  assert.equal(enriched[0]?.kind, "commit");
  if (enriched[0]?.kind !== "commit") {
    return;
  }
  assert.equal(enriched[0].authorLogin, "commit-bot");
  assert.equal(enriched[0].avatarUrl, "https://avatars.githubusercontent.com/u/199161495?v=4");
});

test("mergePullRequestConversationItems sorts ascending and dedupes", () => {
  const items = mergePullRequestConversationItems(
    [
      {
        id: 2,
        event: "commented",
        created_at: "2024-01-03T10:00:00Z",
        user: { login: "octocat" },
        body: "Comment",
      },
      {
        id: 1,
        event: "committed",
        created_at: "2024-01-02T10:00:00Z",
        actor: { login: "octocat" },
        commit: { sha: "abc", message: "Initial fix" },
      },
    ],
    [],
  );

  assert.equal(items.length, 2);
  assert.equal(items[0]?.kind, "commit");
  assert.equal(items[1]?.kind, "issueComment");
});

test("mergePullRequestConversationItems attaches review threads to review event", () => {
  const items = mergePullRequestConversationItems(
    [
      {
        id: 7,
        event: "reviewed",
        state: "commented",
        created_at: "2024-01-05T09:00:00Z",
        user: { login: "octocat", avatar_url: "https://github.com/octocat.png" },
        body: "Summary note.",
      },
    ],
    [
      {
        id: 100,
        pull_request_review_id: 7,
        body: "Why this change?",
        path: "src/app.ts",
        diff_hunk: "@@ -1 +1 @@",
        line: 12,
        created_at: "2024-01-05T10:00:00Z",
        html_url: "https://example.com/#discussion_r100",
        user: { login: "octocat", avatar_url: "https://github.com/octocat.png" },
      },
    ],
  );

  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "review");
  if (items[0]?.kind !== "review") {
    return;
  }
  assert.equal(items[0].body, "Summary note.");
  assert.equal(items[0].threads.length, 1);
  assert.equal(items[0].threads[0]?.comments[0]?.body, "Why this change?");
});
