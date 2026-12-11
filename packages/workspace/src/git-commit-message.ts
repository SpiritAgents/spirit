import { runGit } from "./git-runner.js";

const FIELD_SEP = "\x1f";

export interface GitCommitMessageSnapshot {
  isRepository: boolean;
  oid: string;
  subject: string;
  author: string;
  authoredAt: string;
  /** Raw commit message from git `%B` (subject line + optional body). */
  fullMessage: string;
}

export function subjectFromGitFullMessage(fullMessage: string): string {
  const firstLine = fullMessage.split(/\r?\n/u)[0] ?? "";
  return firstLine.trim();
}

export function parseGitCommitMessageOutput(
  raw: string,
): Omit<GitCommitMessageSnapshot, "isRepository"> | undefined {
  const trimmedEnd = raw.replace(/\r?\n$/u, "");
  if (!trimmedEnd.trim()) {
    return undefined;
  }
  const fields = trimmedEnd.split(FIELD_SEP);
  if (fields.length < 4) {
    return undefined;
  }
  const oid = fields[0]?.trim() ?? "";
  const author = fields[1]?.trim() ?? "";
  const authoredAt = fields[2]?.trim() ?? "";
  const fullMessage = fields.slice(3).join(FIELD_SEP);
  if (!oid) {
    return undefined;
  }
  return {
    oid,
    author,
    authoredAt,
    fullMessage,
    subject: subjectFromGitFullMessage(fullMessage),
  };
}

const EMPTY_SNAPSHOT: GitCommitMessageSnapshot = {
  isRepository: false,
  oid: "",
  subject: "",
  author: "",
  authoredAt: "",
  fullMessage: "",
};

export async function readGitCommitMessage(
  repoRoot: string,
  oid: string,
): Promise<GitCommitMessageSnapshot> {
  const trimmedOid = oid.trim();
  if (!trimmedOid) {
    return EMPTY_SNAPSHOT;
  }
  try {
    const { stdout: repoFlag } = await runGit(repoRoot, ["rev-parse", "--is-inside-work-tree"]);
    if (repoFlag.trim() !== "true") {
      return EMPTY_SNAPSHOT;
    }

    const { stdout } = await runGit(repoRoot, [
      "log",
      "-1",
      `--format=format:%H${FIELD_SEP}%an${FIELD_SEP}%ai${FIELD_SEP}%B`,
      trimmedOid,
    ]);

    const parsed = parseGitCommitMessageOutput(stdout);
    if (!parsed) {
      return EMPTY_SNAPSHOT;
    }
    return { isRepository: true, ...parsed };
  } catch {
    return EMPTY_SNAPSHOT;
  }
}
