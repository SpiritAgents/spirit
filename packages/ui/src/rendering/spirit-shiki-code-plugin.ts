import type { CodeHighlighterPlugin } from "streamdown";
import type { BundledLanguage, BundledTheme, LanguageRegistration, TokensResult } from "shiki";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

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
const subscribers = new Map<string, Set<(result: TokensResult) => void>>();
const languageLoadPromises = new Map<string, Promise<void>>();
let highlighterPromise: Promise<HighlighterCore> | null = null;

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
  const head = code.slice(0, 100);
  const tail = code.length > 100 ? code.slice(-100) : "";
  return `${lang}:${themes[0]}:${themes[1]}:${code.length}:${head}:${tail}`;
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

function getHighlighterCore(): Promise<HighlighterCore> {
  highlighterPromise ??= Promise.all([
    import("@shikijs/themes/light-plus"),
    import("@shikijs/themes/dark-plus"),
  ])
    .then(([lightPlus, darkPlus]) =>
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

/** Fine-grained Shiki highlighting plugin shared by Streamdown and tool card UIs. */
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
    const cached = tokensCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    if (callback) {
      let set = subscribers.get(cacheKey);
      if (!set) {
        set = new Set();
        subscribers.set(cacheKey, set);
      }
      set.add(callback);
    }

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
        setCachedTokens(cacheKey, result);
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
        subscribers.delete(cacheKey);
      });

    return null;
  },
};
