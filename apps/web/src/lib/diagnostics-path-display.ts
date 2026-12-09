const SUMMARY_DETAIL_MAX = 80;

export function truncateSummaryDetail(value: string, max = SUMMARY_DETAIL_MAX): string {
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max - 1)}…`;
}
