import { explainGitHubApiError } from "./api-error.js";
import type {
  AutomationTriggerPollOutput,
  AutomationTriggerPollTarget,
  AutomationTriggerProviderEvent,
} from "@spiritagent/extension-sdk/automation";
import type { GitHubAutomationEvent } from "./automation-types.js";
import {
  fetchRepositoryMaxIssueNumber,
  filterNewGitHubAutomationEvents,
  githubAutomationRepoKey,
  listRepositoryIssuesForAutomation,
  type GitHubAutomationIssuesEtagEntry,
} from "./automation-events.js";

export const MAX_AUTOMATION_REPO_POLL_CONCURRENCY = 5;

type GitHubTarget = AutomationTriggerPollTarget & {
  config: { owner: string; repo: string; event: GitHubAutomationEvent };
  lastSeenNumber?: number;
};

function githubTarget(target: AutomationTriggerPollTarget): GitHubTarget {
  const { owner, repo, event } = target.config;
  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    (event !== "pull_request_created" && event !== "issue_created")
  ) {
    throw new Error("Invalid GitHub Automation trigger config.");
  }
  const lastSeenNumber = target.state?.lastSeenNumber;
  if (
    lastSeenNumber !== undefined &&
    (typeof lastSeenNumber !== "number" ||
      !Number.isSafeInteger(lastSeenNumber) ||
      lastSeenNumber < 0)
  ) {
    throw new Error("Invalid GitHub Automation trigger checkpoint.");
  }
  return {
    ...target,
    config: { owner, repo, event },
    ...(lastSeenNumber === undefined ? {} : { lastSeenNumber }),
  };
}

function providerEvent(target: GitHubTarget, item: { number: number; htmlUrl: string }) {
  const label =
    target.config.event === "pull_request_created" ? "Pull request created" : "Issue created";
  return {
    id: item.htmlUrl,
    summary: `${label} (${item.htmlUrl}).`,
    context: {
      owner: target.config.owner,
      repo: target.config.repo,
      event: target.config.event,
      number: item.number,
      url: item.htmlUrl,
    },
    checkpoint: { lastSeenNumber: item.number },
  } satisfies AutomationTriggerProviderEvent;
}

/** Poll once per repository with bounded concurrency and checkpoint only consumed events. */
export async function pollGitHubAutomationTriggerProvider(input: {
  triggers: AutomationTriggerPollTarget[];
  signal: AbortSignal;
  loadAccessToken: () => Promise<string | undefined>;
  clearAuthorization: () => Promise<void>;
  etagCache?: Map<string, GitHubAutomationIssuesEtagEntry>;
  maxConcurrency?: number;
}): Promise<AutomationTriggerPollOutput> {
  const accessToken = await input.loadAccessToken();
  if (!accessToken) {
    return {
      results: input.triggers.map((trigger) => ({
        automationId: trigger.automationId,
        error: "Connect GitHub before running this Automation.",
      })),
    };
  }

  const targets: GitHubTarget[] = [];
  const results: AutomationTriggerPollOutput["results"] = [];
  for (const trigger of input.triggers) {
    try {
      targets.push(githubTarget(trigger));
    } catch (error) {
      results.push({
        automationId: trigger.automationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const groups = new Map<string, GitHubTarget[]>();
  for (const target of targets) {
    const key = githubAutomationRepoKey(target.config.owner, target.config.repo);
    const group = groups.get(key) ?? [];
    group.push(target);
    groups.set(key, group);
  }

  const groupList = [...groups.values()];
  const groupOutputs: Array<AutomationTriggerPollOutput["results"]> = Array.from(
    { length: groupList.length },
    () => [],
  );
  const clearAuthorization = async () => {
    input.etagCache?.clear();
    await input.clearAuthorization();
  };

  async function pollGroup(group: GitHubTarget[]): Promise<AutomationTriggerPollOutput["results"]> {
    const groupResults: AutomationTriggerPollOutput["results"] = [];
    const first = group[0]!;
    const { owner, repo } = first.config;
    const uninitialized = group.filter((target) => target.lastSeenNumber === undefined);
    const initialized = group.filter((target) => target.lastSeenNumber !== undefined);
    let pending = group;
    try {
      input.signal.throwIfAborted();
      if (initialized.length === 0) {
        const lastSeenNumber = await fetchRepositoryMaxIssueNumber(accessToken!, owner, repo, {
          signal: input.signal,
        });
        for (const target of uninitialized) {
          groupResults.push({
            automationId: target.automationId,
            checkpoint: { lastSeenNumber },
          });
        }
        return groupResults;
      }

      const sinceNumber = Math.min(
        ...initialized.map((target) => target.lastSeenNumber ?? Number.MAX_SAFE_INTEGER),
      );
      const fetchedItems = await listRepositoryIssuesForAutomation(accessToken!, owner, repo, {
        sinceNumber,
        signal: input.signal,
        etagCache: input.etagCache,
        onFirstPage:
          uninitialized.length > 0
            ? ({ maxIssueNumber }) => {
                for (const target of uninitialized) {
                  groupResults.push({
                    automationId: target.automationId,
                    checkpoint: { lastSeenNumber: maxIssueNumber },
                  });
                }
                pending = initialized;
              }
            : undefined,
      });
      // Concurrent repository activity can shift REST page boundaries between requests.
      const items = [...new Map(fetchedItems.map((item) => [item.number, item])).values()];
      for (const target of initialized) {
        const lastSeenNumber = target.lastSeenNumber ?? 0;
        const events = filterNewGitHubAutomationEvents(
          items,
          target.config.event,
          lastSeenNumber,
        ).map((item) => providerEvent(target, item));
        groupResults.push({
          automationId: target.automationId,
          ...(events.length > 0 ? { events } : { checkpoint: { lastSeenNumber } }),
        });
      }
    } catch (error) {
      input.signal.throwIfAborted();
      const message = (await explainGitHubApiError(error, clearAuthorization)).message;
      for (const target of pending) {
        groupResults.push({ automationId: target.automationId, error: message });
      }
    }
    return groupResults;
  }

  const concurrency = Math.max(
    1,
    Math.min(input.maxConcurrency ?? MAX_AUTOMATION_REPO_POLL_CONCURRENCY, groupList.length),
  );
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (true) {
        const currentIndex = nextIndex;
        if (currentIndex >= groupList.length) return;
        nextIndex = currentIndex + 1;
        input.signal.throwIfAborted();
        groupOutputs[currentIndex] = await pollGroup(groupList[currentIndex]!);
      }
    }),
  );

  for (const groupResult of groupOutputs) {
    results.push(...groupResult);
  }
  return { results };
}
