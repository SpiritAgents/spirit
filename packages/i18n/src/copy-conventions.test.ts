import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import enUS from "./locales/en-US.json" with { type: "json" };

const srcDir = path.dirname(fileURLToPath(import.meta.url));

function collectStrings(
  value: unknown,
  out: Array<{ key: string; text: string }> = [],
  prefix = "",
) {
  if (typeof value === "string") {
    out.push({ key: prefix, text: value });
    return out;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      collectStrings(v, out, prefix ? `${prefix}.${k}` : k);
    }
  }
  return out;
}

describe("i18n copy conventions", () => {
  it("uses Unicode ellipsis instead of ASCII three-period ellipsis across all locale packs", () => {
    for (const subdir of ["locales", "cli-locales"]) {
      const dir = path.join(srcDir, subdir);
      for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".json"))) {
        const data = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as unknown;
        const offenders = collectStrings(data).filter(({ text }) => text.includes("..."));
        expect(offenders, `${subdir}/${file} contains ASCII ellipsis`).toEqual([]);
      }
    }
  });

  it("uses Title Case for short English UI labels", () => {
    expect(enUS.settings.hooksAdd).toBe("Add Hook");
    expect(enUS.settings.hooksFailClosed).toBe("Fail Closed on Errors");
    expect(enUS.settings.commitAttribution).toBe("Commit Attribution");
    expect(enUS.settings.prAttribution).toBe("PR Attribution");
    expect(enUS.settings.capabilityImageGenerationLabel).toBe("Image Generation");
    expect(enUS.settings.capabilityVideoGenerationLabel).toBe("Video Generation");
    expect(enUS.automations.generate).toBe("Generate Automation");
    expect(enUS.automations.create).toBe("Create Automation");
    expect(enUS.automations.dialogTitle).toBe("Create Automation");
    expect(enUS.marketplace.showLess).toBe("Show Less");
    expect(enUS.workspace.hideFileTree).toBe("Hide File Tree");
    expect(enUS.workspace.showFileTree).toBe("Show File Tree");
    expect(enUS.queue.moveUp).toBe("Move Up");
    expect(enUS.queue.sendNow).toBe("Send Now");
    expect(enUS.workspaceTrust.allowOnce).toBe("Allow Once");
    expect(enUS.workspaceTrust.alwaysTrust).toBe("Always Trust");
    expect(enUS.workspaceTrust.openHookScript).toBe("Open Script in Default Editor");
    expect(enUS.workspaceTrust.openTaskFile).toBe("Open Tasks File in Default Editor");
    expect(enUS.workspaceTrust.openMcpFile).toBe("Open MCP Config File in Default Editor");
  });
});
