export function mcpBlobLength(blob: string): number {
  // Base64 is ASCII. Preserve code point counts for nonstandard payloads without
  // materializing a character array for the entire resource.
  const supplementary = /[\u{10000}-\u{10ffff}]/gu;
  let length = blob.length;
  while (supplementary.test(blob)) {
    length -= 1;
  }
  return length;
}
