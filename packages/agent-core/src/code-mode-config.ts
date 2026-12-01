export type CodeModeSetting = "function-calling" | "hybrid" | "code-mode";

export const CODE_MODE_SETTINGS: readonly CodeModeSetting[] = [
  "function-calling",
  "hybrid",
  "code-mode",
];

export const DEFAULT_CODE_MODE: CodeModeSetting = "hybrid";

export const EXECUTE_TOOL_NAME = "execute";

export function normalizeCodeModeSetting(value: unknown): CodeModeSetting {
  if (value === "function-calling" || value === "hybrid" || value === "code-mode") {
    return value;
  }
  return DEFAULT_CODE_MODE;
}

export function isCodeModeEnabled(mode: CodeModeSetting | undefined): boolean {
  return mode !== undefined && mode !== "function-calling";
}
