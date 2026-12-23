import type { SpiritIconComponent } from "@spiritagent/icons";
import type { LucideIcon } from "lucide-react";
import { GitFork } from "@spiritagent/icons/git-fork";
import { FoldVertical, MessageCircle, ScrollText, Sparkles } from "lucide-react";

import type { SlashActionKind } from "./skill-slash.js";

export const SLASH_ACTION_ICONS: Record<SlashActionKind, LucideIcon | SpiritIconComponent> = {
  "export-session": ScrollText,
  compact: FoldVertical,
  fork: GitFork,
  "side-chat": MessageCircle,
  skill: Sparkles,
};
