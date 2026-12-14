/** @vitest-environment jsdom */

import "./setup";

import { render } from "@testing-library/react";
import { expect, test } from "vitest";

import { FileContentPreviewFrame } from "@/components/file-content-preview-frame";
import { FileDiffPreviewFrame } from "@/components/file-diff-preview-frame";

const LONG_FILENAME =
  "very-long-component-filename-that-should-truncate-cleanly-without-pushing-delta-badge-outside.tsx";
const LONG_PATH = `apps/web/src/components/nested/deeply/${LONG_FILENAME}`;

test("FileDiffPreviewFrame lets long filenames shrink/truncate while keeping delta badge non-shrinking and chevron reduced-motion aware", () => {
  const { getByRole, getByText } = render(
    <FileDiffPreviewFrame
      relativePath={LONG_PATH}
      languageId="typescript"
      original={"const a = 1;\n"}
      modified={"const a = 2;\nconst b = 3;\n"}
      defaultOpen={false}
    />,
  );

  const trigger = getByRole("button");
  expect(trigger.className).toContain("min-w-0");

  const fileNameEl = getByText(LONG_FILENAME);
  expect(fileNameEl.className).toContain("min-w-0");
  expect(fileNameEl.className).toContain("shrink");
  expect(fileNameEl.className).toContain("truncate");
  expect(fileNameEl.className).not.toContain("shrink-0");

  const dirEl = getByText("apps/web/src/components/nested/deeply");
  expect(dirEl.className).toContain("min-w-0");
  expect(dirEl.className).toContain("flex-1");
  expect(dirEl.className).toContain("truncate");

  const deltaBadge = trigger.querySelector("span.ms-auto");
  expect(deltaBadge).not.toBeNull();
  expect(deltaBadge?.className).toContain("shrink-0");
  expect(deltaBadge?.textContent).toContain("+2");
  expect(deltaBadge?.textContent).toContain("-1");

  const chevron = trigger.querySelector("svg.transition-transform");
  expect(chevron).not.toBeNull();
  expect(chevron?.getAttribute("class")).toContain("motion-reduce:transition-none");
});

test("FileContentPreviewFrame lets long filenames shrink/truncate and disables chevron transition under reduce-motion", () => {
  const { getByRole, getByText } = render(
    <FileContentPreviewFrame
      relativePath={LONG_PATH}
      languageId="typescript"
      content={"export const value = 1;\n"}
      defaultOpen={false}
    />,
  );

  const trigger = getByRole("button");
  const fileNameEl = getByText(LONG_FILENAME);
  expect(fileNameEl.className).toContain("min-w-0");
  expect(fileNameEl.className).toContain("shrink");
  expect(fileNameEl.className).toContain("truncate");
  expect(fileNameEl.className).not.toContain("shrink-0");

  const dirEl = getByText("apps/web/src/components/nested/deeply");
  expect(dirEl.className).toContain("min-w-0");
  expect(dirEl.className).toContain("flex-1");
  expect(dirEl.className).toContain("truncate");

  const chevron = trigger.querySelector("svg.transition-transform");
  expect(chevron).not.toBeNull();
  expect(chevron?.getAttribute("class")).toContain("motion-reduce:transition-none");
});
