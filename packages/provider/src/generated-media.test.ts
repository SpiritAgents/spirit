import { expect, it } from "vitest";
import { generatedMediaMarkdown } from "./generated-media.js";

it("round-trips Markdown delimiters, encoded-looking names and HTML attributes as local paths", () => {
  const path = '/a (b)/一%20#?&"<>[c]\\d.png';
  const markdown = generatedMediaMarkdown("image", path);
  const destination = /^!\[Generated image\]\(([^()\s]+)\)$/u.exec(markdown)?.[1];
  expect(decodeURIComponent(destination!)).toBe(path);
  expect(generatedMediaMarkdown("video", 'C:\\A (B)\\x#%&".mp4')).toBe(
    '<video src="C:/A%20%28B%29/x%23%25%26%22.mp4" controls></video>',
  );
});
