import type { LucideIcon } from "lucide-react";
import { FoldVertical, GitFork, MessageCircle, ScrollText, Sparkles } from "lucide-react";

import type { SlashActionKind } from "./skill-slash.js";

export const SLASH_ACTION_ICONS: Record<SlashActionKind, LucideIcon> = {
  "export-session": ScrollText,
  compact: FoldVertical,
  fork: GitFork,
  "side-chat": MessageCircle,
  skill: Sparkles,
};
