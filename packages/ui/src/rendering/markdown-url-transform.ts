import { defaultUrlTransform as streamdownDefaultUrlTransform } from "streamdown";
import type { UrlTransform as StreamdownUrlTransform } from "streamdown";

import { decodeMarkdownMediaPath } from "./markdown-local-image-src.js";

export const streamdownUrlTransform: StreamdownUrlTransform = (url, key, node) => {
  if (key === "src" && !decodeMarkdownMediaPath(url)) return "";
  return streamdownDefaultUrlTransform(url, key, node);
};
