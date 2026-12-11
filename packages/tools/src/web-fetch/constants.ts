export const WEB_FETCH_TIMEOUT_MS = 20_000;
export const WEB_FETCH_MAX_LINKS = 200;
export const WEB_FETCH_META_VALUE_MAX_BYTES = 512;
export const WEB_FETCH_MAX_REDIRECTS = 5;
export const WEB_FETCH_MAX_TEXT_BYTES = 5 * 1024 * 1024;
/** Consistent with WORKSPACE_IMAGE_FILE_MAX_BYTES (8 MiB) in @spiritagent/workspace. */
export const WEB_FETCH_MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export const WEB_FETCH_ACCEPT_HEADER =
  "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.5";

export const WEB_FETCH_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";
