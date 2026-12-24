import type { TFunction } from "i18next";

export const DOODLE_PLAIN_VARIANTS = ["letsBuild"] as const;

export const DOODLE_WORKSPACE_VARIANT = "doSomethingIn" as const;

export type DoodlePlainVariantId = (typeof DOODLE_PLAIN_VARIANTS)[number];

export type DoodleVariantId = DoodlePlainVariantId | typeof DOODLE_WORKSPACE_VARIANT;

export function doodlePool(includeWorkspaceVariants: boolean): readonly DoodleVariantId[] {
  if (includeWorkspaceVariants) {
    return [...DOODLE_PLAIN_VARIANTS, DOODLE_WORKSPACE_VARIANT];
  }
  return DOODLE_PLAIN_VARIANTS;
}

export function pickDoodleVariant(options: {
  includeWorkspaceVariants: boolean;
  random?: () => number;
}): DoodleVariantId {
  const pool = doodlePool(options.includeWorkspaceVariants);
  const random = options.random ?? Math.random;
  const index = Math.floor(random() * pool.length);
  return pool[Math.min(index, pool.length - 1)]!;
}

const doodleVariantBySessionKey = new Map<string, DoodleVariantId>();

function normalizeDoodleSessionKey(sessionKey: string): string {
  return sessionKey.trim() || "__no-session__";
}

/** Rolls again for a new thread, since the host may reuse the session ID of an empty draft. */
export function rerollDoodleVariantForSession(
  sessionKey: string,
  options: {
    includeWorkspaceVariants: boolean;
    random?: () => number;
  },
): void {
  doodleVariantBySessionKey.set(normalizeDoodleSessionKey(sessionKey), pickDoodleVariant(options));
}

/** Stable per-session variant; shared across hook instances so panes do not re-roll independently. */
export function resolveDoodleVariantForSession(
  sessionKey: string,
  options: {
    includeWorkspaceVariants: boolean;
    random?: () => number;
  },
): DoodleVariantId {
  const normalizedKey = normalizeDoodleSessionKey(sessionKey);
  let variantId = doodleVariantBySessionKey.get(normalizedKey);
  if (!variantId) {
    variantId = pickDoodleVariant(options);
    doodleVariantBySessionKey.set(normalizedKey, variantId);
  }
  return variantId;
}

export function resolveDoodle(
  t: TFunction,
  variantId: DoodleVariantId,
  workspaceLabel: string | null,
): string {
  if (variantId === DOODLE_WORKSPACE_VARIANT && !workspaceLabel) {
    return t("app.doodle.letsBuild");
  }
  return t(`app.doodle.${variantId}`, {
    workspace: workspaceLabel ?? "",
  });
}
