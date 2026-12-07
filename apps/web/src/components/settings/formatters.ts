export function formatSettingsTime(unixMs?: number): string {
  if (typeof unixMs !== "number") {
    return "—";
  }
  return new Date(unixMs).toLocaleString("zh-Hans-CN", { hour12: false });
}
