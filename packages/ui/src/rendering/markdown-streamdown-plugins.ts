import { defaultSchema, type Schema } from "hast-util-sanitize";
import rehypeSanitize from "rehype-sanitize";
import { defaultRehypePlugins } from "streamdown";
import type { Pluggable } from "unified";

import {
  normalizeMarkdownLocalUrls,
  preserveLocalMarkdownUrlsBeforeHarden,
  restoreLocalMarkdownUrlsAfterHarden,
} from "./markdown-harden-local-urls.js";

const streamdownExtraTagNames = ["video", "picture", "source", "sup", "sub"] as const;

/** Only host readers may resolve local media paths. */
export const streamdownSanitizeSchema: Schema = {
  ...defaultSchema,
  tagNames: [...new Set([...(defaultSchema.tagNames ?? []), ...streamdownExtraTagNames])],
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "tel"],
    // An empty list disables protocol checking in hast-util-sanitize. Allow no named scheme.
    src: [""],
  },
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), "metastring"],
    video: [...(defaultSchema.attributes?.video ?? []), "src", "controls"],
    // The default schema keeps srcSet. MarkdownImageSource checks each candidate separately.
    source: [...(defaultSchema.attributes?.source ?? []), "media"],
    img: [...(defaultSchema.attributes?.img ?? []), "alt", "width", "height", "src"],
  },
};

export const streamdownRehypePlugins: Pluggable[] = [
  defaultRehypePlugins.raw,
  normalizeMarkdownLocalUrls,
  [rehypeSanitize, streamdownSanitizeSchema],
  preserveLocalMarkdownUrlsBeforeHarden,
  defaultRehypePlugins.harden,
  restoreLocalMarkdownUrlsAfterHarden,
];
