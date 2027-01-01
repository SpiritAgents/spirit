type SupportedImageExtension = ".bmp" | ".gif" | ".ico" | ".jpeg" | ".jpg" | ".png" | ".webp";

export interface SupportedImageFile {
  extension: SupportedImageExtension;
  mimeType: string;
}

const SUPPORTED_IMAGE_MIME_TYPES: Record<SupportedImageExtension, string> = {
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

function fileExtensionFromPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const basename = normalized.slice(normalized.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot < 0) {
    return "";
  }
  return basename.slice(dot).toLowerCase();
}

export function hasSupportedImageExtension(filePath: string): boolean {
  return supportedImageExtension(filePath) !== undefined;
}

type PreviewableImageExtension = SupportedImageExtension | ".svg";

export interface PreviewableImageFile {
  extension: PreviewableImageExtension;
  mimeType: string;
}

const SVG_PREVIEW_MIME_TYPE = "image/svg+xml";
const SVG_SNIFF_BYTES = 8192;

function skipDoctype(text: string, offset: number): number {
  // Only an unquoted '>' outside the internal subset terminates the declaration.
  let depth = 0;
  while (offset < text.length) {
    const char = text[offset];
    if (char === '"' || char === "'") {
      const end = text.indexOf(char, offset + 1);
      if (end < 0) return -1;
      offset = end + 1;
    } else if (text.startsWith("<!--", offset)) {
      const end = text.indexOf("-->", offset + 4);
      if (end < 0) return -1;
      offset = end + 3;
    } else {
      if (char === ">" && depth === 0) return offset + 1;
      if (char === "<" && depth === 0) return -1;
      if (char === "[") depth++;
      if (char === "]") {
        if (depth === 0) return -1;
        depth--;
      }
      offset++;
    }
  }
  return -1;
}

// Consume each prolog token once, even if a long run of comments has no SVG root.
function hasSvgRoot(prefix: string): boolean {
  const text = prefix.trimStart().toLowerCase();
  let offset = 0;
  if (text.startsWith("<?xml")) {
    const end = text.indexOf("?>", 5);
    if (end < 0) return false;
    offset = end + 2;
  }
  while (offset < text.length) {
    if (/\s/u.test(text[offset])) {
      offset++;
    } else if (text.startsWith("<!--", offset)) {
      const end = text.indexOf("-->", offset + 4);
      if (end < 0) return false;
      offset = end + 3;
    } else if (text.startsWith("<!doctype", offset)) {
      offset = skipDoctype(text, offset + 9);
      if (offset < 0) return false;
    } else {
      return /^<svg[\s>]/u.test(text.slice(offset));
    }
  }
  return false;
}

/** Host previews can render SVG locally. Use detectSupportedImageFile for model transports. */
export function detectPreviewableImageFile(
  filePath: string,
  bytes: Uint8Array,
): PreviewableImageFile | undefined {
  if (fileExtensionFromPath(filePath) !== ".svg") {
    return detectSupportedImageFile(filePath, bytes);
  }
  const text = new TextDecoder().decode(bytes.subarray(0, SVG_SNIFF_BYTES));
  if (!hasSvgRoot(text)) {
    return undefined;
  }
  return { extension: ".svg", mimeType: SVG_PREVIEW_MIME_TYPE };
}

export function detectSupportedImageFile(
  filePath: string,
  bytes: Uint8Array,
): SupportedImageFile | undefined {
  const extension = supportedImageExtension(filePath);
  if (!extension) {
    return undefined;
  }

  if (!matchesImageSignature(extension, bytes)) {
    return undefined;
  }

  return {
    extension,
    mimeType: SUPPORTED_IMAGE_MIME_TYPES[extension],
  };
}

function supportedImageExtension(filePath: string): SupportedImageExtension | undefined {
  const extension = fileExtensionFromPath(filePath);
  switch (extension) {
    case ".bmp":
    case ".gif":
    case ".ico":
    case ".jpeg":
    case ".jpg":
    case ".png":
    case ".webp":
      return extension;
    default:
      return undefined;
  }
}

function matchesImageSignature(extension: SupportedImageExtension, bytes: Uint8Array): boolean {
  switch (extension) {
    case ".bmp":
      return hasAsciiPrefix(bytes, "BM");
    case ".png":
      return hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case ".jpg":
    case ".jpeg":
      return hasPrefix(bytes, [0xff, 0xd8, 0xff]);
    case ".gif":
      return hasAsciiPrefix(bytes, "GIF87a") || hasAsciiPrefix(bytes, "GIF89a");
    case ".ico":
      return hasPrefix(bytes, [0x00, 0x00, 0x01, 0x00]);
    case ".webp":
      return hasAsciiPrefix(bytes, "RIFF") && hasAsciiPrefix(bytes.subarray(8), "WEBP");
  }
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) {
    return false;
  }

  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) {
      return false;
    }
  }
  return true;
}

function hasAsciiPrefix(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.length < prefix.length) {
    return false;
  }

  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}
