import {
  COMPOSER_INLINE_CHIP_CLASS,
  COMPOSER_INLINE_CHIP_ICON_CLASS,
} from "./composer-inline-chip-styles.js";
import type { GitCommitAttachment } from "./git-commit-attachment.js";

export const GIT_COMMIT_CHIP_CLASS = COMPOSER_INLINE_CHIP_CLASS;

export const GIT_COMMIT_CHIP_ICON_CLASS = COMPOSER_INLINE_CHIP_ICON_CLASS;

export function formatGitCommitChipLabel(subject: string): string {
  const trimmed = subject.trim();
  // Truncate by code point to avoid splitting surrogate pairs (emoji, etc.) and producing mojibake.
  const points = [...trimmed];
  if (points.length <= 48) {
    return trimmed;
  }
  return `${points.slice(0, 45).join("")}…`;
}

export function formatGitCommitChipTitle(attachment: GitCommitAttachment): string {
  const shortOid = attachment.oid.length > 7 ? attachment.oid.slice(0, 7) : attachment.oid;
  return `${shortOid} — ${attachment.author} — ${attachment.authoredAt}`;
}
