import type { ComponentType } from "react";

import * as spiritIcons from "@spiritagent/icons";
import { FolderExpanded } from "@spiritagent/icons/folder-expanded";
import { GitCommit } from "@spiritagent/icons/git-commit";
import { PullRequest } from "@spiritagent/icons/pull-request";
import {
  Activity,
  Archive,
  BarChart2,
  Bell,
  Book,
  BookOpen,
  Box,
  Brush,
  Bug,
  Calendar,
  Check,
  CircleCheck,
  CirclePlay,
  CircleX,
  Clipboard,
  Clock,
  Cloud,
  Code,
  Code2,
  Cog,
  Compass,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCode,
  FileText,
  Filter,
  Flame,
  FlaskConical,
  Gauge,
  Globe,
  Hammer,
  HardDrive,
  Heart,
  Home,
  Info,
  Key,
  Laptop,
  Layers,
  Link,
  List,
  Loader,
  Lock,
  Mail,
  Minus,
  Monitor,
  Moon,
  Package,
  Pencil,
  Play,
  Plus,
  Printer,
  Puzzle,
  Radio,
  RefreshCw,
  Rocket,
  Rss,
  Save,
  Scissors,
  Search,
  Send,
  Server,
  Settings,
  Share2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Sun,
  Tag,
  Tags,
  Terminal,
  TestTube,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  Upload,
  WandSparkles,
  Workflow,
  Wrench,
  Zap,
} from "lucide-react";

export type TaskIconComponent = ComponentType<{
  className?: string;
  strokeWidth: number | string;
}>;

/** Common names from other icon sets for icons Spirit draws under its own name. */
const SPIRIT_ICON_ALIASES: Readonly<Record<string, TaskIconComponent>> = {
  "folder-open": FolderExpanded,
  "git-commit-horizontal": GitCommit,
  "git-pull-request": PullRequest,
};

/**
 * Curated static registry of Lucide task icons (by kebab-case id + common aliases).
 * Avoids importing `lucide-react/dynamic`, which otherwise emits 1,700+ tiny icon chunks.
 */
const TASK_LUCIDE_ICONS: Readonly<Record<string, TaskIconComponent>> = {
  activity: Activity,
  "alert-triangle": TriangleAlert,
  archive: Archive,
  "bar-chart-2": BarChart2,
  bell: Bell,
  book: Book,
  "book-open": BookOpen,
  box: Box,
  brush: Brush,
  bug: Bug,
  calendar: Calendar,
  check: Check,
  "check-circle": CircleCheck,
  "circle-check": CircleCheck,
  "circle-play": CirclePlay,
  "circle-x": CircleX,
  clipboard: Clipboard,
  clock: Clock,
  cloud: Cloud,
  code: Code,
  "code-2": Code2,
  cog: Cog,
  compass: Compass,
  copy: Copy,
  cpu: Cpu,
  database: Database,
  download: Download,
  edit: Pencil,
  "external-link": ExternalLink,
  eye: Eye,
  "file-code": FileCode,
  "file-text": FileText,
  filter: Filter,
  flame: Flame,
  "flask-conical": FlaskConical,
  gauge: Gauge,
  globe: Globe,
  hammer: Hammer,
  "hard-drive": HardDrive,
  heart: Heart,
  home: Home,
  info: Info,
  key: Key,
  laptop: Laptop,
  layers: Layers,
  link: Link,
  list: List,
  loader: Loader,
  lock: Lock,
  mail: Mail,
  minus: Minus,
  monitor: Monitor,
  moon: Moon,
  package: Package,
  pencil: Pencil,
  play: Play,
  "play-circle": CirclePlay,
  plus: Plus,
  printer: Printer,
  puzzle: Puzzle,
  radio: Radio,
  "refresh-cw": RefreshCw,
  rocket: Rocket,
  rss: Rss,
  save: Save,
  scissors: Scissors,
  search: Search,
  send: Send,
  server: Server,
  settings: Settings,
  "share-2": Share2,
  shield: Shield,
  sliders: SlidersHorizontal,
  "sliders-horizontal": SlidersHorizontal,
  sparkles: Sparkles,
  square: Square,
  star: Star,
  sun: Sun,
  tag: Tag,
  tags: Tags,
  terminal: Terminal,
  "test-tube": TestTube,
  "thumbs-up": ThumbsUp,
  "trash-2": Trash2,
  "triangle-alert": TriangleAlert,
  upload: Upload,
  "wand-2": WandSparkles,
  "wand-sparkles": WandSparkles,
  workflow: Workflow,
  wrench: Wrench,
  "x-circle": CircleX,
  zap: Zap,
};

/**
 * Pure icon resolution (no rendering): Spirit Icons first, then the curated Lucide registry by
 * kebab name. Tasks that declare no `icon.id` (or an unresolvable one) get no icon at all.
 */
type TaskIconResolution =
  | { kind: "spirit"; component: TaskIconComponent }
  | { kind: "lucide"; name: string; component: TaskIconComponent }
  | { kind: "none" };

function toPascalCase(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join("");
}

function toKebabCase(id: string): string {
  return id
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
}

function isIconComponent(value: unknown): value is TaskIconComponent {
  return typeof value === "function" || (typeof value === "object" && value !== null);
}

export function resolveTaskIcon(iconId?: string): TaskIconResolution {
  const trimmed = iconId?.trim() ?? "";
  if (trimmed) {
    const pascal = toPascalCase(trimmed);
    const spirit = Object.hasOwn(spiritIcons, pascal)
      ? (spiritIcons as Record<string, unknown>)[pascal]
      : undefined;
    if (isIconComponent(spirit)) {
      return { kind: "spirit", component: spirit };
    }
    const kebab = toKebabCase(trimmed);
    if (Object.hasOwn(SPIRIT_ICON_ALIASES, kebab)) {
      return { kind: "spirit", component: SPIRIT_ICON_ALIASES[kebab] };
    }
    const lucideComponent = Object.hasOwn(TASK_LUCIDE_ICONS, kebab)
      ? TASK_LUCIDE_ICONS[kebab]
      : undefined;
    if (lucideComponent) {
      return { kind: "lucide", name: kebab, component: lucideComponent };
    }
  }
  return { kind: "none" };
}
