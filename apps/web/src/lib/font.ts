import { flushDesktopRendererStorage } from "./desktop-renderer-storage";
import { readStorageItem, removeStorageItem, writeStorageItem } from "./safe-storage";

export const FONT_STORAGE_KEY = "spirit-desktop-font" as const;
export const SPIRIT_UI_FONT_STACK_VAR = "--spirit-ui-font-stack" as const;
export const SYSTEM_FONT_ID = "system" as const;
/** system-ui is a CSS keyword and must not be quoted, otherwise it is looked up as a concrete font family name and silently falls back. */
export const SYSTEM_FONT_STACK = "system-ui, sans-serif" as const;
export const ARABIC_SYSTEM_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Arabic", "Geeza Pro", "Segoe UI", Tahoma, "Noto Sans Arabic", system-ui, sans-serif' as const;
export const DEFAULT_FONT_ID = SYSTEM_FONT_ID;

export type FontPreference = typeof DEFAULT_FONT_ID | string;

export function getSystemFontStack(locale?: string | null): string {
  const normalized = locale?.trim().replace(/_/g, "-").toLowerCase();
  if (normalized === "ar" || normalized?.startsWith("ar-")) {
    return ARABIC_SYSTEM_FONT_STACK;
  }
  return SYSTEM_FONT_STACK;
}

export function getStoredFont(): FontPreference {
  const raw = readStorageItem(FONT_STORAGE_KEY)?.trim();
  return raw || DEFAULT_FONT_ID;
}

export function setStoredFont(pref: FontPreference): void {
  if (pref === DEFAULT_FONT_ID || !pref.trim()) {
    removeStorageItem(FONT_STORAGE_KEY);
    flushDesktopRendererStorage();
    return;
  }
  writeStorageItem(FONT_STORAGE_KEY, pref.trim());
  flushDesktopRendererStorage();
}

export function applyFontToDocument(pref: FontPreference): void {
  if (typeof document === "undefined") {
    return;
  }

  const root = document.documentElement;
  const normalized = pref.trim();
  if (!normalized || normalized === DEFAULT_FONT_ID) {
    root.style.removeProperty(SPIRIT_UI_FONT_STACK_VAR);
    return;
  }

  root.style.setProperty(SPIRIT_UI_FONT_STACK_VAR, toFontPreferenceStack(normalized, root.lang));
}

export function toFontPreferenceStack(pref: FontPreference, locale?: string | null): string {
  return pref === SYSTEM_FONT_ID ? getSystemFontStack(locale) : toFontFamilyStack(pref, locale);
}

export function toFontFamilyStack(family: string, locale?: string | null): string {
  return `${quoteFontFamily(family)}, ${getSystemFontStack(locale)}`;
}

function quoteFontFamily(family: string): string {
  return `"${family.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
