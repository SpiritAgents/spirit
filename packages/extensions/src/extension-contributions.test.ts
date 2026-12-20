import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "vitest";

import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import {
  collectEnabledExtensionInstructionContributions,
  extensionExposesModelContext,
  summarizeDeclaredExtensionContributionPoints,
} from "./extension-contributions.js";
import { overlayExtensionRulesAndSkills } from "@spiritagent/instructions/contributions";
import { createHostExtensionManager, installPreparedExtensionDirectory } from "./extensions.js";

const VALID_MCP_JSON = `${JSON.stringify(
  {
    servers: {
      bundled: {
        displayName: "Bundled Docs",
        transport: {
          type: "stdio",
          command: "./bin/mcp-server",
          args: ["serve"],
        },
      },
    },
  },
  null,
  2,
)}\n`;

const VALID_HOOKS_JSON = `${JSON.stringify(
  {
    version: 1,
    hooks: {
      sessionStart: [{ command: "hooks/session-start.sh" }],
    },
  },
  null,
  2,
)}\n`;

const VALID_RULE_MD = "# Extension rules\n\nFollow bundled rules.\n";

const VALID_SKILL_MD = `---
name: demo-skill
description: A bundled demo skill.
---

Do the demo skill.
`;

const mcpDeclaration = (name: string, transport: "stdio" | "http" = "stdio") => [
  { name, displayName: { message: "mcp.example.displayName" }, transport },
];
const skillsDeclaration = (name: string) => [
  {
    name,
    displayName: { message: "skills.demo-skill.displayName" },
    summary: { message: "skills.demo-skill.summary" },
  },
];
const HOOKS_DECLARATION = [
  { event: "sessionStart", displayName: { message: "hooks.sessionStart.displayName" } },
];
const RULES_DECLARATION = {
  displayName: { message: "rules.displayName" },
  summary: { message: "rules.summary" },
};

async function writeExtensionPackage(
  packageDir: string,
  options: {
    name: string;
    requestedCapabilities?: string[];
    contributes?: Record<string, unknown>;
    secretSlots?: string[];
    files?: Record<string, string>;
  },
): Promise<void> {
  const { name, files = {}, ...manifest } = options;
  await writePreparedExtension(packageDir, { name, manifest, files });
}

test("collector loads declared instruction contributions from enabled extensions only", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const declaredDir = join(preparedRoot, "declared");
  await writeExtensionPackage(declaredDir, {
    name: "collect-declared",
    requestedCapabilities: ["mcp", "hooks", "skills", "rules"],
    contributes: {
      mcp: mcpDeclaration("bundled"),
      hooks: HOOKS_DECLARATION,
      skills: skillsDeclaration("demo-skill"),
      rules: RULES_DECLARATION,
    },
    files: {
      "mcp.json": VALID_MCP_JSON,
      "hooks.json": VALID_HOOKS_JSON,
      "AGENTS.md": VALID_RULE_MD,
      "skills/demo-skill/SKILL.md": VALID_SKILL_MD,
    },
  });
  await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: declaredDir },
  );

  const undeclaredDir = join(preparedRoot, "undeclared");
  await writeExtensionPackage(undeclaredDir, {
    name: "collect-undeclared",
    files: {
      "mcp.json": VALID_MCP_JSON,
      "hooks.json": VALID_HOOKS_JSON,
      "AGENTS.md": VALID_RULE_MD,
      "skills/other-skill/SKILL.md": `---
name: other-skill
description: Should be ignored.
---

Ignored.
`,
    },
  });
  const undeclared = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: undeclaredDir },
  );
  for (const kind of ["mcp", "hooks", "skills", "rules"] as const) {
    assert.equal(undeclared.manifest.contributes?.[kind], undefined);
  }

  const manager = createHostExtensionManager({
    spiritDataDir,
  });
  const listed = await manager.list();
  const collected = await collectEnabledExtensionInstructionContributions(listed);

  assert.equal(Object.keys(collected.mcp.servers).join(","), "bundled");
  assert.equal(collected.mcpOwnership.bundled?.extensionId, "personal/collect-declared");
  assert.deepEqual(collected.mcpOwnership.bundled?.viewIds, []);
  const bundled = collected.mcp.servers.bundled;
  assert.equal(bundled?.transport.type, "stdio");
  if (bundled?.transport.type === "stdio") {
    const declared = listed.find((item) => item.id === "personal/collect-declared");
    assert.ok(declared);
    assert.equal(bundled.transport.command, resolve(declared.directoryPath, "bin/mcp-server"));
    assert.equal(bundled.transport.cwd, resolve(declared.directoryPath));
  }

  assert.equal(collected.hooks.length, 1);
  assert.equal(collected.hooks[0]?.scope, "extension");
  assert.equal(collected.hooks[0]?.event, "sessionStart");
  assert.equal(collected.hooks[0]?.command, "hooks/session-start.sh");
  assert.equal(
    collected.hooks[0]?.configDir,
    resolve(listed.find((item) => item.id === "personal/collect-declared")?.directoryPath ?? ""),
  );

  assert.equal(collected.skills.length, 1);
  assert.equal(collected.skills[0]?.name, "demo-skill");
  assert.equal(collected.skills[0]?.scope, "extension");
  assert.equal(collected.rules.length, 1);
  assert.equal(collected.rules[0]?.scope, "extension");

  await manager.setEnabled("personal/collect-declared", false);
  const disabledCollected = await collectEnabledExtensionInstructionContributions(
    await manager.list(),
  );
  assert.deepEqual(disabledCollected.mcp.servers, {});
  assert.equal(disabledCollected.hooks.length, 0);
  assert.equal(disabledCollected.skills.length, 0);
  assert.equal(disabledCollected.rules.length, 0);

  const disabledListed = await manager.list();
  const disabledDeclared = disabledListed.find((item) => item.id === "personal/collect-declared");
  assert.ok(disabledDeclared);
  const summary = await summarizeDeclaredExtensionContributionPoints(disabledDeclared);
  assert.deepEqual(summary?.mcp, [
    { name: "bundled", displayName: "Example MCP", transport: "stdio" },
  ]);
  assert.deepEqual(summary?.hooks, [{ event: "sessionStart", displayName: "Session Start" }]);
  assert.deepEqual(summary?.skills, [
    {
      name: "demo-skill",
      displayName: "Demo Skill",
      summary: "Demo skill summary.",
    },
  ]);
  assert.deepEqual(summary?.rules, {
    displayName: "Demo Rules",
    summary: "Demo rules summary.",
  });
});

test("collector rewrites relative stdio entry scripts to absolute paths", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const declaredDir = join(preparedRoot, "declared");
  await writeExtensionPackage(declaredDir, {
    name: "collect-stdio",
    requestedCapabilities: ["mcp"],
    contributes: { mcp: mcpDeclaration("bundled") },
    files: {
      "mcp.json": `${JSON.stringify({
        servers: {
          bundled: {
            displayName: "Bundled",
            type: "stdio",
            command: "node",
            args: ["server.mjs"],
          },
        },
      })}\n`,
      "server.mjs": "export {}\n",
    },
  });
  await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: declaredDir },
  );

  const manager = createHostExtensionManager({ spiritDataDir });
  const listed = await manager.list();
  const collected = await collectEnabledExtensionInstructionContributions(listed);
  const bundled = collected.mcp.servers.bundled;
  assert.equal(bundled?.transport.type, "stdio");
  if (bundled?.transport.type === "stdio") {
    const installed = listed.find((item) => item.id === "personal/collect-stdio");
    assert.ok(installed);
    assert.equal(bundled.transport.command, "node");
    assert.equal(bundled.transport.cwd, resolve(installed.directoryPath));
    assert.deepEqual(bundled.transport.args, [resolve(installed.directoryPath, "server.mjs")]);
  }
});

test("collector keeps the first extension on mcp and skill name collisions", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  for (const [name, label] of [
    ["aaa", "First"],
    ["bbb", "Second"],
  ] as const) {
    const dir = join(preparedRoot, name);
    await writeExtensionPackage(dir, {
      name: `collect-${name}`,
      requestedCapabilities: ["mcp", "skills"],
      contributes: { mcp: mcpDeclaration("shared"), skills: skillsDeclaration("shared-skill") },
      files: {
        "mcp.json": JSON.stringify({
          servers: {
            shared: { transport: { type: "stdio", command: `${label.toLowerCase()}-cmd` } },
          },
        }),
        "skills/shared-skill/SKILL.md": `---\nname: shared-skill\ndescription: ${label} skill.\n---\n\n${label}.\n`,
      },
    });
    await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: dir });
  }

  const manager = createHostExtensionManager({
    spiritDataDir,
  });
  const collected = await collectEnabledExtensionInstructionContributions(await manager.list());
  const shared = collected.mcp.servers.shared;
  assert.equal(shared?.transport.type, "stdio");
  if (shared?.transport.type === "stdio") {
    assert.equal(shared.transport.command, "first-cmd");
  }
  assert.equal(collected.skills.length, 1);
  assert.equal(collected.skills[0]?.description, "First skill.");
  assert.equal(collected.skills[0]?.extensionId, "personal/collect-aaa");
});

test("collector resolves declared MCP secrets and isolates missing credentials", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const privateToken = "private-token-that-must-not-leak";
  const packageDir = join(preparedRoot, "secret-mcp");
  await writeExtensionPackage(packageDir, {
    name: "secret-mcp",
    requestedCapabilities: ["mcp", "secret-storage"],
    secretSlots: ["credentials", "missing"],
    contributes: {
      mcp: [...mcpDeclaration("secured", "http"), ...mcpDeclaration("unavailable", "http")],
    },
    files: {
      "mcp.json": JSON.stringify({
        servers: {
          secured: {
            transport: {
              type: "http",
              url: "http://127.0.0.1/mcp",
              headers: {
                Authorization: "Bearer ${extension-secret:credentials:accessToken}",
              },
            },
          },
          unavailable: {
            transport: {
              type: "http",
              url: "http://127.0.0.1/unavailable",
              headers: { Authorization: "Bearer ${extension-secret:missing}" },
            },
          },
        },
      }),
    },
  });
  await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: packageDir });
  const manager = createHostExtensionManager({ spiritDataDir });
  const logs: string[] = [];
  const collected = await collectEnabledExtensionInstructionContributions(
    await manager.list(),
    (message) => logs.push(message),
    {
      loadSecret: async (_extensionId, key) =>
        key === "credentials" ? JSON.stringify({ accessToken: privateToken }) : undefined,
    },
  );
  const secured = collected.mcp.servers.secured;
  assert.equal(secured?.transport.type, "http");
  if (secured?.transport.type === "http") {
    assert.equal(secured.transport.headers?.Authorization, `Bearer ${privateToken}`);
  }
  assert.equal(collected.mcp.servers.unavailable, undefined);
  assert.ok(collected.mcpOwnership.secured);
  assert.equal(collected.mcpOwnership.unavailable, undefined);
  assert.match(logs.join("\n"), /not configured: missing/);
  assert.doesNotMatch(logs.join("\n"), new RegExp(privateToken));
});

test("collector omits optional MCP secret headers when absent and injects them when configured", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const privateToken = "optional-private-token";
  const packageDir = join(preparedRoot, "optional-secret-mcp");
  await writeExtensionPackage(packageDir, {
    name: "optional-secret-mcp",
    requestedCapabilities: ["mcp", "secret-storage"],
    secretSlots: ["oauthCredentials"],
    contributes: {
      mcp: mcpDeclaration("keyless-capable", "http"),
    },
    files: {
      "mcp.json": JSON.stringify({
        servers: {
          "keyless-capable": {
            transport: {
              type: "http",
              url: "http://127.0.0.1/mcp",
              headers: {
                Authorization: "Bearer ${extension-secret?:oauthCredentials:accessToken}",
              },
            },
          },
        },
      }),
    },
  });
  await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: packageDir });
  const manager = createHostExtensionManager({ spiritDataDir });
  const listed = await manager.list();

  const withoutSecret = await collectEnabledExtensionInstructionContributions(listed, undefined, {
    loadSecret: async () => undefined,
  });
  const keyless = withoutSecret.mcp.servers["keyless-capable"];
  assert.equal(keyless?.transport.type, "http");
  if (keyless?.transport.type === "http") {
    assert.equal(keyless.transport.headers, undefined);
  }
  assert.ok(withoutSecret.mcpOwnership["keyless-capable"]);

  const withoutStorage = await collectEnabledExtensionInstructionContributions(listed);
  const keylessWithoutStorage = withoutStorage.mcp.servers["keyless-capable"];
  assert.equal(keylessWithoutStorage?.transport.type, "http");
  if (keylessWithoutStorage?.transport.type === "http") {
    assert.equal(keylessWithoutStorage.transport.headers, undefined);
  }

  const withSecret = await collectEnabledExtensionInstructionContributions(listed, undefined, {
    loadSecret: async () => JSON.stringify({ accessToken: privateToken }),
  });
  const authorized = withSecret.mcp.servers["keyless-capable"];
  assert.equal(authorized?.transport.type, "http");
  if (authorized?.transport.type === "http") {
    assert.equal(authorized.transport.headers?.Authorization, `Bearer ${privateToken}`);
  }
});

test("overlay keeps user and workspace skills ahead of extension skills", async () => {
  const overlay = overlayExtensionRulesAndSkills(
    [
      {
        id: "user-rule",
        scope: "user",
        title: "User rules",
        path: "/tmp/AGENTS.md",
        content: "user",
      },
    ],
    [
      {
        id: "user-skill",
        scope: "user",
        name: "shared-skill",
        description: "User skill",
        path: "/tmp/skills/shared-skill/SKILL.md",
      },
    ],
    {
      mcp: { servers: {} },
      mcpOwnership: {},
      hooks: [],
      skills: [
        {
          id: "ext-skill",
          extensionId: "spirit.demo",
          extensionName: "Demo",
          scope: "extension",
          name: "shared-skill",
          description: "Extension skill",
          path: "/tmp/ext/skills/shared-skill/SKILL.md",
          content: "ext",
        },
        {
          id: "ext-only",
          extensionId: "spirit.demo",
          extensionName: "Demo",
          scope: "extension",
          name: "ext-only",
          description: "Extension only",
          path: "/tmp/ext/skills/ext-only/SKILL.md",
          content: "only",
        },
      ],
      rules: [
        {
          id: "ext-rule",
          extensionId: "spirit.demo",
          extensionName: "Demo",
          scope: "extension",
          title: "Extension Demo rules",
          path: "/tmp/ext/AGENTS.md",
          content: "ext rules",
        },
      ],
    },
  );

  assert.equal(overlay.skills.length, 2);
  assert.equal(overlay.skills[0]?.scope, "user");
  assert.equal(overlay.skills[1]?.scope, "extension");
  assert.equal(overlay.skills[1]?.name, "ext-only");
  assert.equal(overlay.rules.length, 2);
  assert.equal(overlay.rules[1]?.scope, "extension");
});

test("extensionExposesModelContext filters MCP-only extensions using isMcpServerVisible", () => {
  const mcpOnlyExtension = {
    id: "built-in/alpha",
    enabled: true,
    manifest: {
      requestedCapabilities: ["provider", "mcp"],
      contributes: {
        mcp: [{ name: "alpha-search", displayName: "Alpha Search", transport: "extension" }],
      },
    },
  } as unknown as Parameters<typeof extensionExposesModelContext>[0];

  assert.equal(extensionExposesModelContext(mcpOnlyExtension), true);
  assert.equal(
    extensionExposesModelContext(mcpOnlyExtension, {
      isMcpServerVisible: () => false,
    }),
    false,
  );
  assert.equal(
    extensionExposesModelContext(mcpOnlyExtension, {
      isMcpServerVisible: (name) => name === "alpha-search",
    }),
    true,
  );

  const skillAndMcpExtension = {
    id: "built-in/combo",
    enabled: true,
    manifest: {
      requestedCapabilities: ["mcp", "skills"],
      contributes: {
        mcp: [{ name: "combo-search", displayName: "Combo Search", transport: "extension" }],
        skills: [{ name: "combo-skill", displayName: "Combo Skill", summary: "Demo" }],
      },
    },
  } as unknown as Parameters<typeof extensionExposesModelContext>[0];

  assert.equal(
    extensionExposesModelContext(skillAndMcpExtension, {
      isMcpServerVisible: () => false,
    }),
    true,
  );
});

test("parallel instruction collection preserves deterministic sorted order and first-wins shadowing under staggered async loads", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  for (const [suffix, label] of [
    ["a", "Alpha"],
    ["b", "Beta"],
    ["c", "Gamma"],
  ] as const) {
    const dir = join(preparedRoot, `par-${suffix}`);
    await writeExtensionPackage(dir, {
      name: `par-${suffix}`,
      requestedCapabilities: ["mcp", "hooks", "skills", "rules", "secret-storage"],
      secretSlots: ["apiKey"],
      contributes: {
        mcp: [
          ...mcpDeclaration(`unique-${suffix}`, "http"),
          ...mcpDeclaration("shared-server", "http"),
        ],
        hooks: HOOKS_DECLARATION,
        skills: [...skillsDeclaration(`skill-${suffix}`), ...skillsDeclaration("shared-skill")],
        rules: RULES_DECLARATION,
      },
      files: {
        "mcp.json": JSON.stringify({
          servers: {
            [`unique-${suffix}`]: {
              transport: {
                type: "http",
                url: `http://127.0.0.1/${suffix}`,
                headers: { Authorization: "Bearer ${extension-secret:apiKey}" },
              },
            },
            "shared-server": {
              transport: {
                type: "http",
                url: `http://127.0.0.1/shared-${suffix}`,
                headers: { Authorization: "Bearer ${extension-secret:apiKey}" },
              },
            },
          },
        }),
        "hooks.json": JSON.stringify({
          version: 1,
          hooks: { sessionStart: [{ command: `hooks/${suffix}.sh` }] },
        }),
        "AGENTS.md": `# ${label} rules\n`,
        [`skills/skill-${suffix}/SKILL.md`]: `---\nname: skill-${suffix}\ndescription: ${label} unique.\n---\n\n${label}.\n`,
        "skills/shared-skill/SKILL.md": `---\nname: shared-skill\ndescription: ${label} shared.\n---\n\n${label}.\n`,
      },
    });
    await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: dir });
  }

  const manager = createHostExtensionManager({ spiritDataDir });
  const listed = await manager.list();
  const secretCalls: string[] = [];
  const logs: string[] = [];
  const delays: Record<string, number> = {
    "personal/par-a": 50,
    "personal/par-b": 20,
    "personal/par-c": 5,
  };

  const collected = await collectEnabledExtensionInstructionContributions(
    [...listed].reverse(),
    (message) => logs.push(message),
    {
      loadSecret: async (extensionId) => {
        secretCalls.push(extensionId);
        await new Promise((resolve) => setTimeout(resolve, delays[extensionId] ?? 0));
        return `token-${extensionId}`;
      },
    },
  );

  // Deterministic sorted order preserved for hooks, skills, rules, and MCP server keys.
  assert.deepEqual(
    collected.hooks.map((hook) => hook.extensionId),
    ["personal/par-a", "personal/par-b", "personal/par-c"],
  );
  assert.deepEqual(
    collected.rules.map((rule) => rule.extensionId),
    ["personal/par-a", "personal/par-b", "personal/par-c"],
  );
  assert.deepEqual(
    collected.skills.map((skill) => `${skill.extensionId}:${skill.name}`),
    [
      "personal/par-a:shared-skill",
      "personal/par-a:skill-a",
      "personal/par-b:skill-b",
      "personal/par-c:skill-c",
    ],
  );
  assert.deepEqual(Object.keys(collected.mcp.servers), [
    "unique-a",
    "shared-server",
    "unique-b",
    "unique-c",
  ]);
  assert.equal(collected.mcpOwnership["shared-server"]?.extensionId, "personal/par-a");
  // Shadowed shared-server entries on par-b and par-c should not invoke loadSecret for the shadowed server.
  assert.equal(secretCalls.filter((id) => id === "personal/par-b").length, 1);
  assert.equal(secretCalls.filter((id) => id === "personal/par-c").length, 1);
  assert.equal(logs.filter((line) => line.includes("shadowed mcp server")).length, 2);
  assert.equal(logs.filter((line) => line.includes("shadowed skill")).length, 2);
});
