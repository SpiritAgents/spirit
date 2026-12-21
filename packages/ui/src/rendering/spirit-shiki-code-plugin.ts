import type { CodeHighlighterPlugin } from "streamdown";
import type { BundledLanguage, BundledTheme, LanguageRegistration, TokensResult } from "shiki";
import type { HighlighterCore } from "shiki/core";

import { SPIRIT_SHIKI_PLUS_THEMES } from "./spirit-shiki-themes.js";

type GrammarLoader = () => Promise<{ default: LanguageRegistration[] }>;

/**
 * Curated lazy grammar table covering common code/config/markup languages.
 * Using `shiki/core` + `@shikijs/langs/*` avoids bundling 200+ obscure grammars
 * (e.g. emacs-lisp, wolfram, fortran) and the 622 KB Oniguruma WASM binary.
 */
const CURATED_LANGUAGE_LOADERS: Readonly<Record<string, GrammarLoader>> = {
  astro: () => import("@shikijs/langs/astro"),
  bat: () => import("@shikijs/langs/bat"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  css: () => import("@shikijs/langs/css"),
  csv: () => import("@shikijs/langs/csv"),
  dart: () => import("@shikijs/langs/dart"),
  diff: () => import("@shikijs/langs/diff"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  elixir: () => import("@shikijs/langs/elixir"),
  go: () => import("@shikijs/langs/go"),
  graphql: () => import("@shikijs/langs/graphql"),
  hcl: () => import("@shikijs/langs/hcl"),
  html: () => import("@shikijs/langs/html"),
  http: () => import("@shikijs/langs/http"),
  ini: () => import("@shikijs/langs/ini"),
  java: () => import("@shikijs/langs/java"),
  javascript: () => import("@shikijs/langs/javascript"),
  json: () => import("@shikijs/langs/json"),
  jsonc: () => import("@shikijs/langs/jsonc"),
  jsx: () => import("@shikijs/langs/jsx"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  latex: () => import("@shikijs/langs/latex"),
  less: () => import("@shikijs/langs/less"),
  lua: () => import("@shikijs/langs/lua"),
  makefile: () => import("@shikijs/langs/makefile"),
  markdown: () => import("@shikijs/langs/markdown"),
  mdx: () => import("@shikijs/langs/mdx"),
  nginx: () => import("@shikijs/langs/nginx"),
  php: () => import("@shikijs/langs/php"),
  powershell: () => import("@shikijs/langs/powershell"),
  prisma: () => import("@shikijs/langs/prisma"),
  proto: () => import("@shikijs/langs/proto"),
  python: () => import("@shikijs/langs/python"),
  regex: () => import("@shikijs/langs/regex"),
  ruby: () => import("@shikijs/langs/ruby"),
  rust: () => import("@shikijs/langs/rust"),
  scss: () => import("@shikijs/langs/scss"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  sql: () => import("@shikijs/langs/sql"),
  svelte: () => import("@shikijs/langs/svelte"),
  swift: () => import("@shikijs/langs/swift"),
  terraform: () => import("@shikijs/langs/terraform"),
  toml: () => import("@shikijs/langs/toml"),
  tsx: () => import("@shikijs/langs/tsx"),
  typescript: () => import("@shikijs/langs/typescript"),
  vue: () => import("@shikijs/langs/vue"),
  xml: () => import("@shikijs/langs/xml"),
  yaml: () => import("@shikijs/langs/yaml"),
  zig: () => import("@shikijs/langs/zig"),
};

const CURATED_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  bash: "shellscript",
  batch: "bat",
  "c#": "csharp",
  "c++": "cpp",
  cc: "cpp",
  cjs: "javascript",
  cmd: "bat",
  cs: "csharp",
  cts: "typescript",
  cxx: "cpp",
  docker: "dockerfile",
  ex: "elixir",
  exs: "elixir",
  gql: "graphql",
  h: "c",
  hpp: "cpp",
  htm: "html",
  js: "javascript",
  kt: "kotlin",
  kts: "kotlin",
  make: "makefile",
  md: "markdown",
  mjs: "javascript",
  mts: "typescript",
  patch: "diff",
  ps: "powershell",
  ps1: "powershell",
  pwsh: "powershell",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "shellscript",
  shell: "shellscript",
  svg: "xml",
  tex: "latex",
  tf: "terraform",
  ts: "typescript",
  yml: "yaml",
  zsh: "shellscript",
};

const SUPPORTED_LANGUAGES = Object.freeze([
  ...Object.keys(CURATED_LANGUAGE_LOADERS),
  ...Object.keys(CURATED_LANGUAGE_ALIASES),
]) as readonly BundledLanguage[];

const MAX_TOKENS_CACHE_ENTRIES = 500;
const tokensCache = new Map<string, TokensResult>();
const inFlight = new Set<string>();
const inFlightShouldCache = new Map<string, boolean>();
const subscribers = new Map<string, Set<(result: TokensResult) => void>>();
const languageLoadPromises = new Map<string, Promise<void>>();
let highlighterPromise: Promise<HighlighterCore> | null = null;
let skipCacheDepth = 0;

/**
 * Runs a Shiki highlight request without inserting newly computed tokens into the shared
 * LRU cache (used for intermediate streaming prefixes so they do not evict completed blocks).
 */
export function withUncachedShikiHighlight<T>(fn: () => T): T {
  skipCacheDepth += 1;
  try {
    return fn();
  } finally {
    skipCacheDepth -= 1;
  }
}

function hashCodeContent(code: string): number {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i += 1) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function plainErrorFallbackResult(code: string): TokensResult {
  const emptyStyle = Object.freeze({});
  return {
    tokens: code.split("\n").map((line) => [
      {
        content: line,
        color: "inherit",
        htmlStyle: emptyStyle,
        offset: 0,
      },
    ]),
  };
}

function resolveCanonicalLanguage(language: string): string | undefined {
  const normalized = language.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (Object.hasOwn(CURATED_LANGUAGE_LOADERS, normalized)) {
    return normalized;
  }
  return Object.hasOwn(CURATED_LANGUAGE_ALIASES, normalized)
    ? CURATED_LANGUAGE_ALIASES[normalized]
    : undefined;
}

function getThemeName(theme: BundledTheme | { name?: string }): string {
  return typeof theme === "string" ? theme : (theme.name ?? "custom");
}

function makeTokensCacheKey(code: string, lang: string, themes: [string, string]): string {
  const head = code.slice(0, 64);
  const tail = code.length > 64 ? code.slice(-64) : "";
  return `${lang}:${themes[0]}:${themes[1]}:${code.length}:${hashCodeContent(code).toString(36)}:${head}:${tail}`;
}

function getCachedTokens(key: string): TokensResult | undefined {
  const hit = tokensCache.get(key);
  if (hit === undefined) {
    return undefined;
  }
  tokensCache.delete(key);
  tokensCache.set(key, hit);
  return hit;
}

function setCachedTokens(key: string, result: TokensResult): void {
  tokensCache.delete(key);
  tokensCache.set(key, result);
  if (tokensCache.size > MAX_TOKENS_CACHE_ENTRIES) {
    const oldest = tokensCache.keys().next().value;
    if (oldest !== undefined) {
      tokensCache.delete(oldest);
    }
  }
}

/** Read-only synchronous cache lookup without triggering async Shiki loading. */
export function peekCachedShikiTokens(options: {
  code: string;
  language: BundledLanguage;
  themes: [BundledTheme, BundledTheme];
}): TokensResult | null {
  const canonical = resolveCanonicalLanguage(options.language) ?? "text";
  const themeNames: [string, string] = [
    getThemeName(options.themes[0]),
    getThemeName(options.themes[1]),
  ];
  const cacheKey = makeTokensCacheKey(options.code, canonical, themeNames);
  return getCachedTokens(cacheKey) ?? null;
}

function getHighlighterCore(): Promise<HighlighterCore> {
  highlighterPromise ??= Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("@shikijs/themes/light-plus"),
    import("@shikijs/themes/dark-plus"),
  ])
    .then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, lightPlus, darkPlus]) =>
      createHighlighterCore({
        themes: [lightPlus, darkPlus],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      }),
    )
    .catch((error: unknown) => {
      highlighterPromise = null;
      throw error;
    });
  return highlighterPromise;
}

async function ensureLanguageLoaded(highlighter: HighlighterCore, lang: string): Promise<string> {
  if (highlighter.getLoadedLanguages().includes(lang)) {
    return lang;
  }
  const loader = Object.hasOwn(CURATED_LANGUAGE_LOADERS, lang)
    ? CURATED_LANGUAGE_LOADERS[lang]
    : undefined;
  if (!loader) {
    return "text";
  }
  let pending = languageLoadPromises.get(lang);
  if (!pending) {
    pending = loader()
      .then((grammar) => highlighter.loadLanguage(grammar))
      .catch((error) => {
        languageLoadPromises.delete(lang);
        throw error;
      });
    languageLoadPromises.set(lang, pending);
  }
  await pending;
  return highlighter.getLoadedLanguages().includes(lang) ? lang : "text";
}

const DEFAULT_THEMES: [BundledTheme, BundledTheme] = [
  SPIRIT_SHIKI_PLUS_THEMES[0],
  SPIRIT_SHIKI_PLUS_THEMES[1],
];

export const spiritShikiCodePlugin: CodeHighlighterPlugin = {
  name: "shiki",
  type: "code-highlighter",
  supportsLanguage(language: BundledLanguage): boolean {
    return resolveCanonicalLanguage(language) !== undefined;
  },
  getSupportedLanguages(): BundledLanguage[] {
    return [...SUPPORTED_LANGUAGES];
  },
  getThemes(): [BundledTheme, BundledTheme] {
    return DEFAULT_THEMES;
  },
  highlight({ code, language, themes }, callback): TokensResult | null {
    const canonical = resolveCanonicalLanguage(language) ?? "text";
    const themeNames: [string, string] = [getThemeName(themes[0]), getThemeName(themes[1])];
    const cacheKey = makeTokensCacheKey(code, canonical, themeNames);
    const cached = getCachedTokens(cacheKey);
    if (cached) {
      return cached;
    }

    const shouldCache = skipCacheDepth === 0;
    if (callback) {
      let set = subscribers.get(cacheKey);
      if (!set) {
        set = new Set();
        subscribers.set(cacheKey, set);
      }
      set.add(callback);
    }

    if (inFlight.has(cacheKey)) {
      if (shouldCache) {
        inFlightShouldCache.set(cacheKey, true);
      }
      return null;
    }

    inFlight.add(cacheKey);
    inFlightShouldCache.set(cacheKey, shouldCache);

    void getHighlighterCore()
      .then(async (highlighter) => {
        const resolvedLang =
          canonical === "text" ? "text" : await ensureLanguageLoaded(highlighter, canonical);
        const result = highlighter.codeToTokens(code, {
          lang: resolvedLang,
          themes: {
            light: themeNames[0],
            dark: themeNames[1],
          },
        });
        const persist = inFlightShouldCache.get(cacheKey) ?? shouldCache;
        inFlight.delete(cacheKey);
        inFlightShouldCache.delete(cacheKey);
        if (persist) {
          setCachedTokens(cacheKey, result);
        }
        const waiting = subscribers.get(cacheKey);
        if (waiting) {
          subscribers.delete(cacheKey);
          for (const listener of waiting) {
            listener(result);
          }
        }
      })
      .catch((error) => {
        console.error("[Spirit Shiki] Failed to highlight code:", error);
        inFlight.delete(cacheKey);
        inFlightShouldCache.delete(cacheKey);
        const waiting = subscribers.get(cacheKey);
        if (waiting) {
          subscribers.delete(cacheKey);
          const fallback = plainErrorFallbackResult(code);
          for (const listener of waiting) {
            listener(fallback);
          }
        }
      });

    return null;
  },
};
