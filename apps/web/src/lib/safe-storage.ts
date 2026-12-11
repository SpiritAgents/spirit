/** Safe `localStorage` accessors that tolerate unavailable storage (SSR, tests, privacy mode). */

export function readStorageItem(key: string): string | null {
  if (typeof localStorage === "undefined") {
    return null;
  }
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageItem(key: string, value: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode write failures.
  }
}

export function removeStorageItem(key: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage access failures.
  }
}
