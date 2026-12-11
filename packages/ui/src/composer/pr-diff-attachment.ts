import type { PullRequestChipStatus } from "@spiritagent/api/composer";

export type { PrDiffAttachment, PullRequestChipStatus } from "@spiritagent/api/composer";

export function resolvePullRequestChipStatus(detail: {
  merged: boolean;
  state: "open" | "closed";
  draft: boolean;
}): PullRequestChipStatus {
  if (detail.merged) {
    return "merged";
  }
  if (detail.state === "closed") {
    return "closed";
  }
  if (detail.draft) {
    return "draft";
  }
  return "open";
}
