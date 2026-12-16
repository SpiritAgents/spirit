import type { HighlighterCore } from "shiki/core";

let highlighterPromise: Promise<HighlighterCore> | null = null;

async function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [
        { createHighlighterCore },
        { createJavaScriptRegexEngine },
        { default: langTypescript },
        { default: themeGithubDark },
        { default: themeGithubLight },
      ] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        import("@shikijs/langs/typescript"),
        import("@shikijs/themes/github-dark"),
        import("@shikijs/themes/github-light"),
      ]);

      return createHighlighterCore({
        themes: [themeGithubDark, themeGithubLight],
        langs: [langTypescript],
        engine: createJavaScriptRegexEngine(),
      });
    })();
  }

  return highlighterPromise;
}

const highlightHtmlCache = new Map<string, Promise<string>>();

export function highlightLandingTypeScript(code: string): Promise<string> {
  const cached = highlightHtmlCache.get(code);
  if (cached) {
    return cached;
  }

  const pending = (async () => {
    const highlighter = await getHighlighter();
    // Dual-theme output emits --shiki-light/--shiki-dark variables, switched by html.dark in index.css
    return highlighter.codeToHtml(code, {
      lang: "typescript",
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
    });
  })().catch((error) => {
    highlightHtmlCache.delete(code);
    throw error;
  });

  highlightHtmlCache.set(code, pending);
  return pending;
}

export function preloadLandingCodeHighlighter(): void {
  void getHighlighter();
}
