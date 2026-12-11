import type { HostTodoRecord } from "@spiritagent/api/tools";

import type { DesktopTodoItem } from "@spiritagent/api/types";

export function mapHostTodoToDesktopItem(record: HostTodoRecord): DesktopTodoItem {
  return {
    id: record.id,
    title: record.title,
    status: record.status,
    createdAtUnixMs: record.createdAtUnixMs,
    updatedAtUnixMs: record.updatedAtUnixMs,
    ...(record.completedAtUnixMs !== undefined
      ? { completedAtUnixMs: record.completedAtUnixMs }
      : {}),
  };
}
