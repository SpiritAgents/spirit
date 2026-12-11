import {
  GIT_CHIP_ACTIONS,
  decodeGitCommitRecords,
  decodeWorkLocationKind,
  optionalBoolean,
  optionalFiniteNumber,
  optionalObject,
  optionalString,
  requireEnum,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const gitRoutes: readonly StaticApiRoute[] = [
  {
    method: "POST",
    path: "/api/git/chip",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const action = requireEnum(obj, "action", GIT_CHIP_ACTIONS);
      const extraNote = optionalString(obj, "extraNote");
      return runHostCommand("submitGitChip", {
        request: {
          action,
          ...(extraNote !== undefined && extraNote.trim() ? { extraNote } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/git/pending-branch",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const branch = requireString(obj, "branch");
      return runHostCommand("setPendingGitBranch", { branch });
    },
  },
  {
    method: "POST",
    path: "/api/git/work-location",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const workLocation = decodeWorkLocationKind(obj.workLocation, "workLocation");
      return runHostCommand("setWorkLocation", { workLocation });
    },
  },
  {
    method: "POST",
    path: "/api/git/checkout",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const branch = requireString(obj, "branch", { nonEmpty: true });
      const discardLocalChanges = optionalBoolean(obj, "discardLocalChanges") ?? false;
      return runHostCommand("checkoutGitBranch", { branch, discardLocalChanges });
    },
  },
  {
    method: "POST",
    path: "/api/git/merge-worktree",
    handler: ({ runHostCommand }) => runHostCommand("mergeWorktreeToMain"),
  },
  {
    method: "POST",
    path: "/api/git/push",
    handler: ({ runHostCommand }) => runHostCommand("pushGitBranch"),
  },
  {
    method: "POST",
    path: "/api/git/refresh-snapshot",
    handler: ({ runHostCommand }) => runHostCommand("refreshGitSnapshot"),
  },
  {
    method: "POST",
    path: "/api/git/commit",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const message = optionalString(obj, "message");
      return runHostCommand("commitChanges", {
        request: message !== undefined ? { message } : {},
      });
    },
  },
  {
    method: "POST",
    path: "/api/git/working-tree",
    handler: ({ runHostCommand }) => runHostCommand("readGitWorkingTree"),
  },
  {
    method: "POST",
    path: "/api/git/history",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const maxCount = optionalFiniteNumber(obj, "maxCount");
      const skip = optionalFiniteNumber(obj, "skip");
      const existingLogCommits =
        obj.existingLogCommits !== undefined
          ? decodeGitCommitRecords(obj.existingLogCommits, "existingLogCommits")
          : undefined;
      return runHostCommand("readGitHistory", {
        request: {
          ...(maxCount !== undefined ? { maxCount } : {}),
          ...(skip !== undefined ? { skip } : {}),
          ...(existingLogCommits !== undefined ? { existingLogCommits } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/git/commit-message",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const oid = requireString(obj, "oid", { nonEmpty: true });
      return runHostCommand("readGitCommitMessage", { request: { oid } });
    },
  },
];
