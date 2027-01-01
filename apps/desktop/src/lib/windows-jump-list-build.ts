import type { SessionListItem } from "@spiritagent/api/types";
import {
  buildJumpListNewSessionLaunchArgs,
  buildJumpListSessionLaunchArgs,
  parseJumpListSessionId,
} from "./windows-launch-argv.js";

export const JUMP_LIST_RECENT_LIMIT = 5;
export const TRAY_RECENT_LIMIT = 5;
export const TRAY_MORE_LIMIT = 10;
export const JUMP_LIST_TITLE_MAX = 260;

export type JumpListTaskItem = {
  type: "task";
  title: string;
  program: string;
  args: string;
  iconPath: string;
  iconIndex: number;
};

export type JumpListCategoryBuilt =
  | { type: "custom"; name: string; items: JumpListTaskItem[] }
  | { type: "tasks"; items: JumpListTaskItem[] };

export function pickRecentSessions(
  sessions: readonly SessionListItem[],
  limit: number,
): SessionListItem[] {
  return selectRecentSessions(sessions, Number.isFinite(limit) ? Math.floor(limit) : 0);
}

export function pickRecentSessionsForJumpList(
  sessions: readonly SessionListItem[],
): SessionListItem[] {
  return selectRecentSessions(
    sessions,
    JUMP_LIST_RECENT_LIMIT,
    (session) => parseJumpListSessionId(session.sessionId) !== null,
  );
}

function selectRecentSessions(
  sessions: readonly SessionListItem[],
  limit: number,
  eligible?: (session: SessionListItem) => boolean,
): SessionListItem[] {
  if (limit <= 0) return [];
  const sortAll = () =>
    (eligible ? sessions.filter(eligible) : [...sessions])
      .sort((left, right) => right.modifiedAtUnixMs - left.modifiedAtUnixMs)
      .slice(0, limit);
  // Insertion is bounded by the small menu sizes. Keep general limits on the stable sort.
  if (limit > TRAY_RECENT_LIMIT + TRAY_MORE_LIMIT) return sortAll();

  const recent: SessionListItem[] = [];
  for (const session of sessions) {
    const time = session.modifiedAtUnixMs;
    if (!Number.isFinite(time)) return sortAll();
    // Older rows and later ties cannot enter a full menu, even with a valid launch ID.
    if (recent.length === limit && time <= recent[limit - 1]!.modifiedAtUnixMs) continue;
    if (eligible && !eligible(session)) continue;
    let index = recent.length;
    while (index > 0 && recent[index - 1]!.modifiedAtUnixMs < time) index -= 1;
    recent.splice(index, 0, session);
    if (recent.length > limit) recent.pop();
  }
  return recent;
}

export function truncateJumpListTitle(title: string, maxLength = JUMP_LIST_TITLE_MAX): string {
  const trimmed = title.trim();
  // Truncate by code point to avoid splitting emoji and other surrogate pairs in the middle.
  const points = [...trimmed];
  if (points.length <= maxLength) {
    return trimmed;
  }
  if (maxLength <= 1) {
    return "…";
  }
  return `${points.slice(0, maxLength - 1).join("")}…`;
}

export function buildJumpListLaunchArgs(launchArgs: string, devMainScript?: string): string {
  const script = devMainScript?.trim();
  if (script) {
    return `"${script}" ${launchArgs}`;
  }
  return launchArgs;
}

export function buildWindowsJumpListCategories(input: {
  recentLabel: string;
  newAgentLabel: string;
  sessions: readonly SessionListItem[];
  execPath: string;
  iconPath: string;
  devMainScript?: string;
}): JumpListCategoryBuilt[] {
  const devMainScript = input.devMainScript?.trim() || undefined;
  const categories: JumpListCategoryBuilt[] = [];
  const recentSessions = pickRecentSessionsForJumpList(input.sessions);

  if (recentSessions.length > 0) {
    categories.push({
      type: "custom",
      name: input.recentLabel,
      items: recentSessions.flatMap((session) => {
        const sessionId = parseJumpListSessionId(session.sessionId);
        if (!sessionId) {
          return [];
        }
        return [
          {
            type: "task" as const,
            title: truncateJumpListTitle(session.displayName?.trim() || sessionId),
            program: input.execPath,
            args: buildJumpListLaunchArgs(buildJumpListSessionLaunchArgs(sessionId), devMainScript),
            iconPath: input.iconPath,
            iconIndex: 0,
          },
        ];
      }),
    });
  }

  categories.push({
    type: "tasks",
    items: [
      {
        type: "task",
        title: input.newAgentLabel,
        program: input.execPath,
        args: buildJumpListLaunchArgs(buildJumpListNewSessionLaunchArgs(), devMainScript),
        iconPath: input.iconPath,
        iconIndex: 0,
      },
    ],
  });

  return categories;
}
