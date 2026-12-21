import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_TRANSLUCENCY,
  parseTranslucencyPreference,
  type TranslucencyPreference,
} from "@spiritagent/api/lib/translucency";
import { loadSpiritConfig } from "@spiritagent/config";

export interface DesktopConfigFlags {
  translucency: TranslucencyPreference;
  onboardingCompleted: boolean;
}

export interface DesktopBootstrapFlags extends DesktopConfigFlags {
  osPrefersDark: boolean;
}

/**
 * Additional-argument prefix passed via `BrowserWindow` `webPreferences.additionalArguments`
 * so `preload.ts` reads initial bootstrap flags synchronously without blocking `sendSync` IPC.
 * Keep the prefix and serialization format in sync with `apps/desktop/electron/preload.ts`.
 */
export const DESKTOP_BOOTSTRAP_FLAGS_ARG_PREFIX = "--spirit-bootstrap-flags=";

export function formatDesktopBootstrapFlagsArg(flags: DesktopBootstrapFlags): string {
  const translucency = parseTranslucencyPreference(flags.translucency);
  const onboardingCompleted = flags.onboardingCompleted ? "1" : "0";
  const osPrefersDark = flags.osPrefersDark ? "1" : "0";
  return `${DESKTOP_BOOTSTRAP_FLAGS_ARG_PREFIX}translucency=${translucency}&onboardingCompleted=${onboardingCompleted}&osPrefersDark=${osPrefersDark}`;
}

export interface DesktopConfigFlagsReader {
  readFlags(): DesktopConfigFlags;
  readTranslucency(): TranslucencyPreference;
  readOnboardingCompleted(): boolean;
  seedFromConfig(config: {
    translucency?: unknown;
    onboardingCompleted?: unknown;
  }): DesktopConfigFlags;
  invalidateCache(): void;
}

const DEFAULT_CONFIG_FLAGS: DesktopConfigFlags = {
  translucency: DEFAULT_TRANSLUCENCY,
  onboardingCompleted: false,
};

/**
 * Synchronous config flag reader for first-frame renderer IPC (`desktop:read-translucency` /
 * `desktop:read-onboarding-completed`). Delegates parsing and schema validation to
 * `@spiritagent/config`'s `loadSpiritConfig` and caches by `(dataDir, mtimeMs, size)` so
 * repeated sync IPC calls avoid re-reading `config.json` when unchanged.
 */
export function createDesktopConfigFlagsReader(
  resolveDataDir: () => string,
): DesktopConfigFlagsReader {
  let cached:
    | {
        dataDir: string;
        mtimeMs: number;
        size: number;
        flags: DesktopConfigFlags;
      }
    | undefined;

  function readFlags(): DesktopConfigFlags {
    const dataDir = resolveDataDir();
    const filePath = path.join(dataDir, "config.json");
    let mtimeMs: number;
    let size: number;
    try {
      const stats = statSync(filePath);
      mtimeMs = stats.mtimeMs;
      size = stats.size;
    } catch {
      cached = undefined;
      return { ...DEFAULT_CONFIG_FLAGS };
    }

    if (
      cached &&
      cached.dataDir === dataDir &&
      cached.mtimeMs === mtimeMs &&
      cached.size === size
    ) {
      return { ...cached.flags };
    }

    let config: ReturnType<typeof loadSpiritConfig>;
    try {
      config = loadSpiritConfig(dataDir);
    } catch {
      cached = undefined;
      return { ...DEFAULT_CONFIG_FLAGS };
    }
    if (!config) {
      cached = undefined;
      return { ...DEFAULT_CONFIG_FLAGS };
    }

    const flags: DesktopConfigFlags = {
      translucency: parseTranslucencyPreference(config["translucency"]),
      onboardingCompleted: config["onboardingCompleted"] === true,
    };

    cached = { dataDir, mtimeMs, size, flags };
    return { ...flags };
  }

  function seedFromConfig(config: {
    translucency?: unknown;
    onboardingCompleted?: unknown;
  }): DesktopConfigFlags {
    const flags: DesktopConfigFlags = {
      translucency: parseTranslucencyPreference(config.translucency),
      onboardingCompleted: config.onboardingCompleted === true,
    };
    const dataDir = resolveDataDir();
    const filePath = path.join(dataDir, "config.json");
    try {
      const stats = statSync(filePath);
      cached = { dataDir, mtimeMs: stats.mtimeMs, size: stats.size, flags };
    } catch {
      cached = undefined;
    }
    return { ...flags };
  }

  return {
    readFlags,
    readTranslucency(): TranslucencyPreference {
      return readFlags().translucency;
    },
    readOnboardingCompleted(): boolean {
      return readFlags().onboardingCompleted;
    },
    seedFromConfig,
    invalidateCache(): void {
      cached = undefined;
    },
  };
}

/** Keep the bounds in sync with `UI_LAYOUT_SCALE_MIN` / `UI_LAYOUT_SCALE_MAX` in `apps/web/src/lib/ui-layout-scale.ts`. */
export function clampUiLayoutScaleValue(scale: number): number {
  return Math.min(1.25, Math.max(0.8, scale));
}

export function readUiLayoutScaleFromFile(cacheFilePath: string): number {
  try {
    const parsed = JSON.parse(readFileSync(cacheFilePath, "utf8")) as { scale?: unknown };
    if (typeof parsed.scale === "number" && Number.isFinite(parsed.scale)) {
      return clampUiLayoutScaleValue(parsed.scale);
    }
  } catch {
    // First launch or missing cache: default zoom 1
  }
  return 1;
}

export function readTrafficLightPositionFromFile(
  cacheFilePath: string,
): { x: number; y: number } | undefined {
  try {
    const parsed = JSON.parse(readFileSync(cacheFilePath, "utf8")) as {
      x?: unknown;
      y?: unknown;
    };
    if (
      typeof parsed.x === "number" &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === "number" &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // First launch or missing cache: use the scale=1 inset
  }
  return undefined;
}
