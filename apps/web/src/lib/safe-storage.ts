type StorageArea = "localStorage" | "sessionStorage";

export function readStorageItem(key: string, area: StorageArea = "localStorage"): string | null {
  try {
    return globalThis[area]?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorageItem(
  key: string,
  value: string,
  area: StorageArea = "localStorage",
): void {
  try {
    globalThis[area]?.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode write failures.
  }
}

export function removeStorageItem(key: string, area: StorageArea = "localStorage"): void {
  try {
    globalThis[area]?.removeItem(key);
  } catch {
    // Ignore storage access failures.
  }
}
