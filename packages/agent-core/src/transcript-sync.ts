/**
 * Index of the first live transcript line that a durable transcript does not hold yet.
 *
 * A transcript only grows, while the live history shrinks on compaction and keeps a tail of
 * the messages it had before. The already-written part of the live history is therefore the
 * longest live prefix that equals the durable transcript's tail: the whole durable transcript
 * before a compaction, the retained tail after one.
 */
export function transcriptAppendStart(
  durableLines: readonly string[],
  liveLines: readonly string[],
): number {
  for (let overlap = Math.min(durableLines.length, liveLines.length); overlap > 0; overlap -= 1) {
    const offset = durableLines.length - overlap;
    let matches = true;
    for (let index = 0; index < overlap; index += 1) {
      if (durableLines[offset + index] !== liveLines[index]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return overlap;
    }
  }
  return 0;
}
