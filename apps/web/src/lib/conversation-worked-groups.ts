import type { ConversationMessageSnapshot as Message } from "@spiritagent/api/types";
import type {
  ConversationProcessItem,
  ConversationRenderItem,
} from "./conversation-process-groups.js";

export type WorkedGroup = {
  kind: "worked-group";
  groupId: string;
  durationMs: number;
  messageIndices: number[];
  children: ConversationProcessItem[];
  expanded: boolean;
};

function firstIndex(item: ConversationProcessItem): number {
  return item.kind === "message" ? item.messageIndex : item.messageIndices[0]!;
}

/** Walk backwards from each response end to find the report after its last tool. */
function workRanges(messages: readonly Message[]) {
  const ranges: { start: number; end: number; durationMs: number }[] = [];
  let end = messages.length;
  while (end > 0) {
    const tail = messages[end - 1]!;
    if (tail.role === "user") {
      end--;
      continue;
    }
    // Send Now ends this response independently of the one it starts.
    const { turnCompletedAt: completedAt, turnOutcome } = tail;
    const settled =
      turnOutcome === "completed" || turnOutcome === "stopped" || turnOutcome === "interrupted";
    const turnEnd = settled && completedAt ? Date.parse(completedAt) : NaN;
    // Approval guidance can insert a user row inside a single runtime turn.
    const next = messages[end];
    const afterNext = messages[end + 1];
    const guidance =
      next?.role === "user" &&
      !next.queued &&
      afterNext?.role === "assistant" &&
      afterNext.turnCompletedAt === completedAt;
    let until = end;
    let hasTool = false;
    let final = end;
    for (let i = end - 1; i >= -1; i--) {
      const row = messages[i];
      const anchor = row?.role === "user" || row?.tool?.taskNotification;
      const boundary = !row || anchor || row.turnCompletedAt !== completedAt;
      if (!boundary && !row.tool?.mcpApp) {
        if (row.tool) hasTool = true;
        else if (!hasTool && row.content.trim()) final = i;
        continue;
      }
      // Only a normal completion can have a final report. Earlier narration belongs to work.
      const keepReport = until === end && !guidance && turnOutcome === "completed";
      const stop = keepReport ? final : until;
      const startedAt = anchor || row?.tool?.mcpApp ? row?.startedAtMs : undefined;
      const finishedAt = stop === end && !guidance ? turnEnd : messages[stop]?.startedAtMs;
      if (
        hasTool &&
        startedAt !== undefined &&
        finishedAt !== undefined &&
        Number.isFinite(startedAt) &&
        finishedAt >= startedAt &&
        finishedAt <= turnEnd
      ) {
        ranges.push({ start: i + 1, end: stop, durationMs: finishedAt - startedAt });
      }
      if (boundary) {
        end = anchor ? i : i + 1;
        break;
      }
      until = i;
      hasTool = false;
    }
  }
  return ranges.reverse();
}

/** Preserve the original process rows so expanding long runs still uses the list virtualizer. */
export function groupCompletedWork(
  messages: readonly Message[],
  items: ConversationProcessItem[],
  scopeKey: string,
): ConversationRenderItem[] {
  const ranges = workRanges(messages);
  if (!ranges.length) return items;
  const result: ConversationRenderItem[] = [];
  let cursor = 0;
  for (const { start, end, durationMs } of ranges) {
    while (cursor < items.length && firstIndex(items[cursor]!) < start) {
      result.push(items[cursor++]!);
    }
    const first = cursor;
    while (cursor < items.length && firstIndex(items[cursor]!) < end) cursor++;
    if (first === cursor) continue;
    const children = items.slice(first, cursor);
    const messageIndices = children.flatMap((item) =>
      item.kind === "message" ? [item.messageIndex] : item.messageIndices,
    );
    if (!messageIndices.some((index) => messages[index]?.tool)) {
      for (const child of children) result.push(child);
      continue;
    }
    result.push({
      kind: "worked-group",
      groupId: `${scopeKey}:worked:${messages[start - 1]!.id}:${messages[start]!.turnCompletedAt}`,
      durationMs,
      messageIndices,
      children,
      expanded: false,
    });
  }
  while (cursor < items.length) result.push(items[cursor++]!);
  return result;
}

export function expandWorkedGroups(
  items: readonly ConversationRenderItem[],
  isOpen: (groupId: string) => boolean,
): readonly ConversationRenderItem[] {
  if (!items.some((item) => item.kind === "worked-group" && isOpen(item.groupId))) return items;
  const rows: ConversationRenderItem[] = [];
  for (const item of items) {
    if (item.kind === "worked-group" && isOpen(item.groupId)) {
      rows.push({ ...item, expanded: true });
      for (const child of item.children) rows.push(child);
    } else rows.push(item);
  }
  return rows;
}
