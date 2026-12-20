import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveWorkspaceDataDir } from "@spiritagent/config/data-paths";

import type { LoadedTaskFile, TaskFileSourceKind } from "./schema.js";

export interface LoadTaskFilesInput {
  workspaceRoot?: string;
  spiritDataDir: string;
}

export function workspaceTasksFilePath(workspaceRoot: string): string {
  return path.join(resolveWorkspaceDataDir(path.resolve(workspaceRoot)), "tasks.json");
}

export function userTasksFilePath(spiritDataDir: string): string {
  return path.join(path.resolve(spiritDataDir), "tasks.json");
}

export function vscodeTasksFilePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), ".vscode", "tasks.json");
}

export function matchesTaskFileVersion(sourceKind: TaskFileSourceKind, json: unknown): boolean {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return false;
  }
  const record = json as Record<string, unknown>;
  if (sourceKind === "vscode-compat") {
    return record.version === "2.0.0";
  }
  return record.schemaVersion === 1;
}

export async function loadTaskFiles(input: LoadTaskFilesInput): Promise<LoadedTaskFile[]> {
  const candidates: { path: string; sourceKind: TaskFileSourceKind }[] = [];
  if (input.workspaceRoot !== undefined) {
    candidates.push({ path: workspaceTasksFilePath(input.workspaceRoot), sourceKind: "workspace" });
  }
  candidates.push({ path: userTasksFilePath(input.spiritDataDir), sourceKind: "user" });
  if (input.workspaceRoot !== undefined) {
    candidates.push({
      path: vscodeTasksFilePath(input.workspaceRoot),
      sourceKind: "vscode-compat",
    });
  }
  const loadedEntries = await Promise.all(
    candidates.map((candidate) => readTaskFile(candidate.path, candidate.sourceKind)),
  );
  const files: LoadedTaskFile[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const loaded = loadedEntries[i];
    if (loaded === undefined || !matchesTaskFileVersion(candidate.sourceKind, loaded.json)) {
      continue;
    }
    files.push({ path: candidate.path, sourceKind: candidate.sourceKind, ...loaded });
  }
  return files;
}

// Strip JSONC syntax only for VS Code files. Trust hashes need the original text.
async function readTaskFile(
  filePath: string,
  sourceKind: TaskFileSourceKind,
): Promise<{ json: unknown; rawText: string } | undefined> {
  let rawText: string;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
  try {
    const json = JSON.parse(sourceKind === "vscode-compat" ? jsoncToJson(rawText) : rawText);
    return { json, rawText };
  } catch {
    return undefined;
  }
}

function isJsonWhitespaceCode(raw: string, index: number): boolean {
  const code = raw.charCodeAt(index);
  if (code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12) {
    return true;
  }
  return code > 127 && /\s/u.test(raw[index]!);
}

/** Returns the first non-whitespace, non-comment character starting at `startIndex`. */
function nextNonTriviaChar(raw: string, startIndex: number): string | undefined {
  let j = startIndex;
  const len = raw.length;
  while (j < len) {
    if (isJsonWhitespaceCode(raw, j)) {
      j += 1;
      continue;
    }
    const ch = raw[j]!;
    if (ch === "/") {
      const next = raw[j + 1];
      if (next === "/") {
        j += 2;
        while (j < len && raw[j] !== "\n") {
          j += 1;
        }
        continue;
      }
      if (next === "*") {
        j += 2;
        while (j < len && !(raw[j] === "*" && raw[j + 1] === "/")) {
          j += 1;
        }
        j = j + 1 < len ? j + 2 : len;
        continue;
      }
    }
    return ch;
  }
  return undefined;
}

/** Single-pass span-slicing JSONC stripper (removes line/block comments and trailing commas). */
function jsoncToJson(raw: string): string {
  const len = raw.length;
  const chunks: string[] = [];
  let sliceStart = 0;

  for (let i = 0; i < len; i += 1) {
    const ch = raw[i]!;
    if (ch === '"') {
      i += 1;
      while (i < len) {
        const sCh = raw[i]!;
        if (sCh === "\\") {
          i += 2;
          continue;
        }
        if (sCh === '"') {
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === "/") {
      const next = raw[i + 1];
      if (next === "/") {
        if (i > sliceStart) {
          chunks.push(raw.slice(sliceStart, i));
        }
        i += 2;
        while (i < len && raw[i] !== "\n") {
          i += 1;
        }
        // Keep the trailing newline (if present) as the start of the next span.
        sliceStart = i < len ? i : len;
        continue;
      }
      if (next === "*") {
        if (i > sliceStart) {
          chunks.push(raw.slice(sliceStart, i));
        }
        i += 2;
        while (i < len && !(raw[i] === "*" && raw[i + 1] === "/")) {
          i += 1;
        }
        if (i + 1 < len) {
          i += 1;
          sliceStart = i + 1;
        } else {
          sliceStart = len;
          break;
        }
        continue;
      }
    }

    if (ch === ",") {
      const nextToken = nextNonTriviaChar(raw, i + 1);
      if (nextToken === "}" || nextToken === "]") {
        if (i > sliceStart) {
          chunks.push(raw.slice(sliceStart, i));
        }
        sliceStart = i + 1;
      }
    }
  }

  if (chunks.length === 0 && sliceStart === 0) {
    return raw;
  }
  if (sliceStart < len) {
    chunks.push(raw.slice(sliceStart));
  }
  return chunks.join("");
}
