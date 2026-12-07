import { describe, expect, test } from "vitest";

import {
  ADAPTIVE_PILL_HYSTERESIS_PX,
  emptySegments,
  resolveAdaptivePillMultiline,
} from "@spiritagent/ui/composer";

describe("resolveAdaptivePillMultiline", () => {
  test("stays pill when empty and no attachments", () => {
    expect(
      resolveAdaptivePillMultiline({
        segments: emptySegments(),
        localFileAttachmentCount: 0,
        currentlyMultiline: false,
        editorMultiline: false,
        singleLineContentWidthPx: 0,
        singleLineAvailableContentWidthPx: 400,
      }),
    ).toBe(false);

    // Clearing text while multiline immediately collapses back to pill.
    expect(
      resolveAdaptivePillMultiline({
        segments: emptySegments(),
        localFileAttachmentCount: 0,
        currentlyMultiline: true,
        editorMultiline: false,
        singleLineContentWidthPx: 0,
        singleLineAvailableContentWidthPx: 400,
      }),
    ).toBe(false);
  });

  test("switches to multiline on explicit newline or local file attachment", () => {
    expect(
      resolveAdaptivePillMultiline({
        segments: [{ kind: "text", value: "line 1\nline 2" }],
        localFileAttachmentCount: 0,
        currentlyMultiline: false,
        editorMultiline: false,
        singleLineContentWidthPx: 80,
        singleLineAvailableContentWidthPx: 400,
      }),
    ).toBe(true);

    expect(
      resolveAdaptivePillMultiline({
        segments: [{ kind: "text", value: "short" }],
        localFileAttachmentCount: 1,
        currentlyMultiline: false,
        editorMultiline: false,
        singleLineContentWidthPx: 40,
        singleLineAvailableContentWidthPx: 400,
      }),
    ).toBe(true);
  });

  test("avoids oscillation at the single-line <-> multiline width boundary using hysteresis", () => {
    const availableSingleLineWidth = 300;

    // 1. In pill mode, text wraps in the narrower slot -> snaps to multiline.
    expect(
      resolveAdaptivePillMultiline({
        segments: [{ kind: "text", value: "long single-line text that wrapped" }],
        localFileAttachmentCount: 0,
        currentlyMultiline: false,
        editorMultiline: true,
        singleLineContentWidthPx: null,
        singleLineAvailableContentWidthPx: availableSingleLineWidth,
      }),
    ).toBe(true);

    // 2. Now in wider multiline mode, the same text fits on 1 line (editorMultiline=false),
    //    with rendered width just above or within hysteresis of the pill slot -> must stay multiline.
    expect(
      resolveAdaptivePillMultiline({
        segments: [{ kind: "text", value: "long single-line text that wrapped" }],
        localFileAttachmentCount: 0,
        currentlyMultiline: true,
        editorMultiline: false,
        singleLineContentWidthPx: availableSingleLineWidth - ADAPTIVE_PILL_HYSTERESIS_PX + 2,
        singleLineAvailableContentWidthPx: availableSingleLineWidth,
      }),
    ).toBe(true);

    // 3. Once shortened cleanly past the hysteresis margin, collapses back to pill.
    expect(
      resolveAdaptivePillMultiline({
        segments: [{ kind: "text", value: "shortened text" }],
        localFileAttachmentCount: 0,
        currentlyMultiline: true,
        editorMultiline: false,
        singleLineContentWidthPx: availableSingleLineWidth - ADAPTIVE_PILL_HYSTERESIS_PX,
        singleLineAvailableContentWidthPx: availableSingleLineWidth,
      }),
    ).toBe(false);
  });
});
