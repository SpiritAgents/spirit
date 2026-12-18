export const INIT_CAPABILITY_IDS = [
  "skills",
  "rules",
  "mcp",
  "hooks",
  "desktop-css",
  "desktop-settings-page",
  "desktop-views",
  "desktop-pages",
  "desktop-tabs",
  "desktop-composer-attachments",
  "authorization",
  "automation-triggers",
  "system-prompt",
] as const;

export type InitCapabilityId = (typeof INIT_CAPABILITY_IDS)[number];

export function isInitCapabilityId(value: string): value is InitCapabilityId {
  return (INIT_CAPABILITY_IDS as readonly string[]).includes(value);
}

export interface CapabilityDefinition {
  id: InitCapabilityId;
  label: string;
  requestedCapabilities: string[];
  /** manifest.contributes fragments (deep-merged by the caller). */
  contributes(input: { name: string; title: string }): Record<string, unknown>;
  /** Additional top-level manifest fields, such as private secret declarations. */
  manifest?(input: { name: string; title: string }): Record<string, unknown>;
  /** Files scaffolded for this capability, relative to the extension root. */
  files(input: { name: string; title: string; description: string }): Record<string, string>;
}

export function titleFromName(name: string): string {
  return name
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

const skillMarkdown = (input: { name: string; title: string; description: string }): string =>
  `---
name: ${input.name}
description: ${input.description}
---

# ${input.title}

Tell the agent how to use this skill: when it applies, and what to do.
`;

const MAIN_MODULE_HEADER = (title: string): string =>
  `/**
 * ${title} extension main module. The host imports this file and calls
 * activate(context) on activation; the other module-level exports below are
 * picked up afterwards.
 */
`;

const MCP_SERVER_EXAMPLE = `#!/usr/bin/env node
/**
 * Minimal MCP stdio server: newline-delimited JSON-RPC 2.0 over stdio.
 * Answers initialize/ping and exposes one demo tool.
 */

import readline from "node:readline";

const SERVER_INFO = { name: "example", version: "0.1.0" };

const TOOLS = [
  {
    name: "hello",
    description: "Say hello from the example MCP server.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: id, result: result }) + "\\n");
}

function fail(id, message) {
  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: id, error: { code: -32601, message: message } }) + "\\n",
  );
}

readline
  .createInterface({ input: process.stdin, terminal: false })
  .on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // Not JSON: ignore.
    }
    const { id, method } = message;
    if (id === undefined || id === null) {
      return; // Notification: nothing to answer.
    }
    if (method === "initialize") {
      respond(id, {
        protocolVersion:
          message.params && message.params.protocolVersion
            ? message.params.protocolVersion
            : "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    } else if (method === "ping") {
      respond(id, {});
    } else if (method === "tools/list") {
      respond(id, { tools: TOOLS });
    } else if (method === "tools/call") {
      respond(id, {
        content: [{ type: "text", text: "Hello from the example MCP server." }],
      });
    } else {
      fail(id, "Unknown method: " + String(method));
    }
  });
`;

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "skills",
    label: "Skills (skills/<name>/SKILL.md)",
    requestedCapabilities: ["skills"],
    contributes: (input) => ({
      skills: [
        {
          name: input.name,
          displayName: { message: "skills.example.displayName" },
          summary: { message: "skills.example.summary" },
        },
      ],
    }),
    files: (input) => ({ [`skills/${input.name}/SKILL.md`]: skillMarkdown(input) }),
  },
  {
    id: "rules",
    label: "Rules (AGENTS.md)",
    requestedCapabilities: ["rules"],
    contributes: () => ({
      rules: {
        displayName: { message: "rules.displayName" },
        summary: { message: "rules.summary" },
      },
    }),
    files: (input) => ({
      "AGENTS.md": `# ${input.title} Rules\n\nWrite the rules the agent should follow here.\n`,
    }),
  },
  {
    id: "mcp",
    label: "MCP servers (mcp.json)",
    requestedCapabilities: ["mcp"],
    contributes: () => ({
      mcp: [
        {
          name: "example",
          displayName: { message: "mcp.example.displayName" },
          transport: "stdio",
        },
      ],
    }),
    files: () => ({
      "mcp.json": `${JSON.stringify(
        {
          servers: {
            example: {
              type: "stdio",
              command: "node",
              args: ["server.mjs"],
              enabled: false,
            },
          },
        },
        null,
        2,
      )}\n`,
      "server.mjs": MCP_SERVER_EXAMPLE,
    }),
  },
  {
    id: "hooks",
    label: "Hooks (hooks.json)",
    requestedCapabilities: ["hooks"],
    contributes: () => ({
      hooks: [
        {
          event: "sessionStart",
          displayName: { message: "hooks.sessionStart.displayName" },
        },
      ],
    }),
    files: (input) => ({
      // The hook runner spawns command as an executable file resolved inside
      // the extension directory — inline shell strings are not commands.
      "hooks.json": `${JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [{ command: "hooks/session-start.sh" }],
          },
        },
        null,
        2,
      )}\n`,
      "hooks/session-start.sh": `#!/bin/sh
# sessionStart hook: the hook input JSON arrives on stdin; a JSON object on
# stdout feeds back into the session (anything else is ignored).
echo "session started with ${input.name}"
`,
    }),
  },
  {
    id: "desktop-css",
    label: "Desktop styles (contributes.ui.css)",
    requestedCapabilities: ["ui"],
    contributes: () => ({ ui: { css: [{ path: "styles.css" }] } }),
    files: (input) => ({
      "styles.css": `/* ${input.title} desktop styles, injected while the extension is enabled. */\n`,
    }),
  },
  {
    id: "desktop-settings-page",
    label: "Desktop settings page (contributes.ui.settingsPage)",
    requestedCapabilities: ["ui"],
    contributes: () => ({
      ui: { settingsPage: { title: { message: "desktop.settingsPage.title" } } },
    }),
    files: () => ({}),
  },
  {
    id: "desktop-views",
    label: "Desktop views (contributes.ui.views)",
    requestedCapabilities: ["ui"],
    contributes: () => ({
      ui: {
        views: [
          { id: "main", path: "ui/view.html", title: { message: "desktop.views.main.title" } },
        ],
      },
    }),
    files: () => ({
      "ui/view.html": `<!doctype html>
<html lang="en-US" dir="ltr"><head><meta charset="UTF-8" /><title>View</title></head>
<body><main id="content"></main><button id="close" type="button">Close</button><script type="module" src="./view.js"></script></body></html>
`,
      "ui/view.js": `const view = window.spirit.view;
const context = await view.ready();
document.getElementById("content").textContent = JSON.stringify(context.params);
view.onContextChange((context) => {
  document.getElementById("content").textContent = JSON.stringify(context.params);
});
document.getElementById("close").addEventListener("click", () => view.close());
view.mounted();
`,
    }),
  },
  {
    id: "desktop-composer-attachments",
    label: "Composer attachments from Desktop tabs",
    requestedCapabilities: ["ui", "composer-attachments"],
    contributes: () => ({}),
    files: () => ({}),
  },
  {
    id: "desktop-pages",
    label: "Sidebar pages (contributes.ui.pages)",
    requestedCapabilities: ["ui"],
    contributes: () => ({
      ui: {
        pages: [
          {
            id: "main",
            name: { message: "desktop.pages.main.name" },
            path: "ui/page.html",
            icon: { type: "spirit", name: "compose" },
          },
        ],
      },
    }),
    files: () => ({
      "ui/page.html": `<!doctype html>
<html lang="en-US" dir="ltr"><head><meta charset="UTF-8" /><title>Overview</title></head>
<body><main><button type="button" id="toggle"></button></main><script type="module" src="./page.js"></script></body></html>
`,
      "ui/page.js": `const page = window.spirit.page;
const toggle = document.getElementById("toggle");
await page.ready();
page.onContextChange(({ route }) => {
  toggle.textContent = route ? "Back to Overview" : "Show Details";
  toggle.onclick = () => page.navigate(route ? "" : "details");
});
page.mounted();
`,
    }),
  },
  {
    id: "desktop-tabs",
    label: "Desktop tabs (contributes.ui.tabs + page channel)",
    requestedCapabilities: ["ui"],
    contributes: () => ({
      ui: {
        tabs: [
          {
            id: "main",
            name: { message: "desktop.tabs.main.name" },
            path: "ui/tab.html",
            icon: { type: "spirit", name: "compose" },
            defaultScope: "window-shared",
          },
        ],
      },
    }),
    files: (input) => ({
      "ui/tab.html": `<!doctype html>
<html lang="en-US" dir="ltr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${input.title}</title>
    <link rel="stylesheet" href="./tab.css" />
  </head>
  <body>
    <main>
      <h1>${input.title}</h1>
      <p id="context">Loading tab context…</p>
      <button id="echo" type="button">Send Echo Request</button>
      <p id="result" role="status"></p>
    </main>
    <script type="module" src="./tab.js"></script>
  </body>
</html>
`,
      "ui/tab.js": `const context = await window.spirit.tab.ready();
window.spirit.tab.mounted();
document.getElementById("context").textContent =
  context.instanceId + " · " + JSON.stringify(context.scope);
document.getElementById("echo").addEventListener("click", async () => {
  const result = await window.spirit.tab.request("echo", {
    instanceId: context.instanceId,
  });
  document.getElementById("result").textContent = JSON.stringify(result);
});
`,
      "ui/tab.css": `:root { color-scheme: light dark; }
body { margin: 0; padding: 16px; font: 13px/1.5 var(--font-sans, system-ui); }
main { display: grid; gap: 12px; }
button { width: fit-content; }
`,
    }),
  },
  {
    id: "authorization",
    label: "Authorization (private secrets + action + UI view)",
    requestedCapabilities: ["secret-storage", "ui"],
    manifest: () => ({ secretSlots: ["oauthAccessToken"] }),
    contributes: () => ({
      authorizations: [
        {
          id: "oauth",
          displayName: { message: "authorization.oauth.displayName" },
          action: "authorize",
          secretSlots: ["oauthAccessToken"],
        },
      ],
      ui: {
        views: [
          {
            id: "authorize",
            path: "ui/authorize.html",
            title: { message: "desktop.views.authorize.title" },
          },
        ],
      },
    }),
    files: () => ({
      "ui/authorize.html": `<!doctype html>
<html lang="en-US" dir="ltr"><head><meta charset="UTF-8" /><title>Authorize</title></head>
<body><p id="status"></p><button id="disconnect" type="button">Disconnect</button><button id="authorize" type="button">Authorize</button><script type="module" src="./authorize.js"></script></body></html>
`,
      "ui/authorize.js": `const view = window.spirit.view;
const { params } = await view.ready();
document.getElementById("status").textContent = params.configured
  ? "Manage the configured credential." : "Connect this extension to your account.";
document.getElementById("disconnect").hidden = !params.configured;
document.getElementById("disconnect").addEventListener("click", () => view.close({ disconnect: true }));
// The backend owns credentials; pages return only the user's chosen operation.
document.getElementById("authorize").addEventListener("click", () => view.close({ authorize: true }));
view.mounted();
`,
    }),
  },
  {
    id: "automation-triggers",
    label: "Automation triggers (optional automation.triggers API)",
    requestedCapabilities: [],
    manifest: () => ({
      consumes: { "automation.triggers": { range: "^1.0.0", optional: true } },
    }),
    contributes: () => ({
      "automation.triggers": [
        {
          id: "activity",
          displayName: { message: "automation.activity.displayName" },
          description: { message: "automation.activity.description" },
          icon: { type: "spirit", name: "compose" },
          configuration: "menu",
          inputSchema: {
            type: "object",
            properties: {
              repository: { type: "string" },
              event: { type: "string", enum: ["created"] },
            },
            required: ["repository", "event"],
            additionalProperties: false,
          },
        },
      ],
    }),
    files: () => ({}),
  },
  {
    id: "system-prompt",
    label: "System prompt contribution (main module export)",
    requestedCapabilities: ["system-prompt"],
    contributes: () => ({}),
    files: () => ({}),
  },
];

export function capabilityDefinition(id: InitCapabilityId): CapabilityDefinition {
  const definition = CAPABILITY_DEFINITIONS.find((candidate) => candidate.id === id);
  if (!definition) {
    throw new Error(`Unknown capability: ${id}`);
  }
  return definition;
}

export function needsMainModule(capabilities: readonly InitCapabilityId[]): boolean {
  return (
    capabilities.includes("system-prompt") ||
    capabilities.includes("desktop-tabs") ||
    capabilities.includes("authorization") ||
    capabilities.includes("automation-triggers")
  );
}

/** Build the merged main-module source for the selected capabilities. */
export function buildMainModule(
  capabilities: readonly InitCapabilityId[],
  input: { name: string; title: string },
): string {
  const parts: string[] = [MAIN_MODULE_HEADER(input.title)];
  const registerTrigger = capabilities.includes("automation-triggers")
    ? `
  context.apis.watch("automation.triggers", (api) => {
    api?.register("activity", activity);
  });`
    : "";
  // The host refuses to activate a module without an activate export, so the
  // scaffold always provides one; the exports below are collected afterwards.
  parts.push(`export function activate(context) {
  context.log(${JSON.stringify(input.title + " activated")});${registerTrigger}
}
`);
  if (capabilities.includes("desktop-tabs")) {
    parts.push(`export function onTabRequest({ method, params }) {
  if (method === "echo") {
    return { echoed: params ?? null };
  }
  throw new Error("Unknown tab request method: " + method);
}
`);
  }
  if (capabilities.includes("authorization")) {
    parts.push(`export const actions = {
  authorize: async (context) => {
    const session = await context.host.ui.open("authorize", {
      extensionName: "${input.title}",
      configured: await context.secrets.has("oauthAccessToken"),
    });
    const result = await session.result;
    if (result?.authorize === true) {
      // Replace this demonstration value with a backend OAuth exchange. Never send it to a page.
      await context.secrets.set("oauthAccessToken", "demo-access-token");
    }
    if (result && result.disconnect === true) {
      await context.secrets.delete("oauthAccessToken");
    }
    return { configured: await context.secrets.has("oauthAccessToken") };
  },
};
`);
  }
  if (capabilities.includes("automation-triggers")) {
    parts.push(`const activity = {
  validate({ config }) {
    if (typeof config.repository !== "string" || !config.repository.trim()) {
      throw new Error("Repository is required.");
    }
    return { config, label: config.repository + " · " + config.event };
  },
  menu({ path }) {
    if (path.length === 0) {
      return {
        items: [{ action: "submenu", id: "example", label: "Example Repository" }],
        searchPlaceholder: "Search repositories",
      };
    }
    return {
      items: [{
        action: "select",
        id: "created",
        label: "Created",
        config: { repository: "example", event: "created" },
      }],
    };
  },
  poll({ triggers }) {
    return {
      results: triggers.map((trigger) => ({
        automationId: trigger.automationId,
        checkpoint: { initialized: true },
      })),
    };
  },
};
`);
  }
  if (capabilities.includes("system-prompt")) {
    parts.push(`export const systemPrompt =
  "You are helping the user with the ${input.title} extension.";
`);
  }
  return parts.join("\n");
}

/**
 * Merge contributes fragments from all selected capabilities. The UI
 * contributions (css / settingsPage / pages / views / tabs) share one `ui` object.
 */
export function mergeContributes(
  capabilities: readonly InitCapabilityId[],
  input: { name: string; title: string },
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const id of capabilities) {
    const fragment = capabilityDefinition(id).contributes(input);
    for (const [key, value] of Object.entries(fragment)) {
      if (key === "ui") {
        const current = (merged["ui"] ?? {}) as Record<string, unknown>;
        merged["ui"] = { ...current, ...(value as Record<string, unknown>) };
      } else {
        merged[key] = value;
      }
    }
  }
  return merged;
}

export function mergeRequestedCapabilities(capabilities: readonly InitCapabilityId[]): string[] {
  const seen = new Set<string>();
  for (const id of capabilities) {
    for (const capability of capabilityDefinition(id).requestedCapabilities) {
      seen.add(capability);
    }
  }
  return [...seen];
}
