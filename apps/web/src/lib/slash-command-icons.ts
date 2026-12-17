import type { LucideIcon } from "lucide-react";
import { FoldVertical, GitFork, MessageCircle, ScrollText, Sparkles } from "lucide-react";

import type { SkillSlashSuggestionKind } from "@spiritagent/ui/composer";

export const SLASH_SUGGESTION_ICONS: Record<SkillSlashSuggestionKind, LucideIcon> = {
  "export-session": ScrollText,
  compact: FoldVertical,
  fork: GitFork,
  "side-chat": MessageCircle,
  skill: Sparkles,
};
