import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { writeJsonAtomic } from "./atomic-file.js";

export interface HostToggleState {
  enabledOverrides?: Record<string, boolean>;
}

export async function loadToggleState(filePath: string): Promise<HostToggleState> {
  if (!existsSync(filePath)) {
    return {};
  }
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as HostToggleState;
    return parsed.enabledOverrides ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveToggleState(filePath: string, state: HostToggleState): Promise<void> {
  await writeJsonAtomic(filePath, state);
}
