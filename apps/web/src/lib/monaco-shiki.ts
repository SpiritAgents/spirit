import { shikiToMonaco } from "@shikijs/monaco";
import darkPlus from "@shikijs/themes/dark-plus";
import lightPlus from "@shikijs/themes/light-plus";
import * as monaco from "monaco-editor";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

import {
  registerSpiritShikiPlusMonacoThemes,
  syncMonacoThemeFromDocument,
} from "@/lib/monaco-theme";
import { isMonacoShikiReady, setMonacoShikiReady } from "@/lib/monaco-shiki-state";

let monacoShikiReadyPromise: Promise<void> | null = null;

export { isMonacoShikiReady } from "@/lib/monaco-shiki-state";

/** Same as Streamdown: Shiki TextMate engine + dark-plus / light-plus themes. */
export function ensureMonacoShikiReady(): Promise<void> {
  if (isMonacoShikiReady()) {
    return Promise.resolve();
  }
  monacoShikiReadyPromise ??= initMonacoShiki().finally(() => {
    monacoShikiReadyPromise = null;
  });
  return monacoShikiReadyPromise;
}

async function initMonacoShiki(): Promise<void> {
  try {
    const langs = await Promise.all([
      import("@shikijs/langs/typescript"),
      import("@shikijs/langs/javascript"),
      import("@shikijs/langs/json"),
      import("@shikijs/langs/markdown"),
      import("@shikijs/langs/css"),
      import("@shikijs/langs/scss"),
      import("@shikijs/langs/less"),
      import("@shikijs/langs/html"),
      import("@shikijs/langs/yaml"),
      import("@shikijs/langs/rust"),
      import("@shikijs/langs/python"),
      import("@shikijs/langs/xml"),
      import("@shikijs/langs/sql"),
      import("@shikijs/langs/shellscript"),
      import("@shikijs/langs/powershell"),
      import("@shikijs/langs/ini"),
    ]);
    const highlighter = await createHighlighterCore({
      themes: [lightPlus, darkPlus],
      langs,
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
    shikiToMonaco(highlighter, monaco);
    setMonacoShikiReady(true);
    registerSpiritShikiPlusMonacoThemes();
    syncMonacoThemeFromDocument();
  } catch (error) {
    setMonacoShikiReady(false);
    console.error("[spirit] Monaco Shiki init failed", error);
    throw error;
  }
}
