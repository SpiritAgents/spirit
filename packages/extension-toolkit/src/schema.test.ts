import assert from "node:assert/strict";
import { test } from "vitest";

import {
  EXTENSION_HOST_KINDS,
  MARKETPLACE_HOST_KINDS,
  assertMarketplaceExtensionName,
  parseExtensionDump,
  parseHookContributionPresentations,
  parseMarketplaceIndex,
  parseMcpContributionPresentations,
  parseNpmPackageSpecifier,
  parseRuleContributionPresentation,
  parseSkillContributionPresentations,
  parseSupportedHosts,
  resolveMarketplaceExtensionSource,
} from "./schema.js";

function validEntry(): Record<string, unknown> {
  return {
    name: "extension-hello",
    version: "1.0.0",
    source: { source: "npm", package: "@spiritagents/extension-hello@1.0.0" },
    icon: "extensions/extension-hello/icon.svg",
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: {
          displayName: "Hello",
          description: "Example Spirit extension.",
          keywords: { example: "example", smoke: "smoke" },
        },
        skills: { example: { displayName: "Example Skill", summary: "Example skill summary." } },
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    author: { name: "Spirit", email: "support@spirit.dev" },
    category: "development",
    keywords: [{ message: "metadata.keywords.example" }, { message: "metadata.keywords.smoke" }],
    homepage: "https://spirit.dev/extensions/extension-hello",
    featured: true,
    manifest: {
      supportedHosts: ["cli", "desktop"],
      activationEvents: ["onStartup"],
      requestedCapabilities: ["skills"],
      contributes: {
        skills: [
          {
            name: "example",
            displayName: { message: "skills.example.displayName" },
            summary: { message: "skills.example.summary" },
          },
        ],
      },
    },
  };
}

function validIndex(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: "spirit-official",
    displayName: "Spirit Official",
    description: "Official Spirit extension registry.",
    owner: { name: "Spirit", email: "support@spirit.dev", url: "https://spirit.dev" },
    extensions: [validEntry()],
  };
}

test("parseMarketplaceIndex accepts npm-style person strings for owner and author", () => {
  const index = parseMarketplaceIndex({
    ...validIndex(),
    owner: "Spirit <support@spirit.dev> (https://spirit.dev)",
    extensions: [{ ...validEntry(), author: "Spirit <support@spirit.dev>" }],
  });
  assert.deepEqual(index.owner, {
    name: "Spirit",
    email: "support@spirit.dev",
    url: "https://spirit.dev",
  });
  assert.deepEqual(index.extensions[0]?.author, { name: "Spirit", email: "support@spirit.dev" });
});

test("parseMarketplaceIndex rejects a person string without a name", () => {
  assert.throws(
    () =>
      parseMarketplaceIndex({
        ...validIndex(),
        owner: "<support@spirit.dev>",
        extensions: [validEntry()],
      }),
    /owner must name the person/,
  );
});

test("entry name must be kebab-case", () => {
  assert.equal(assertMarketplaceExtensionName("extension-hello", "name"), "extension-hello");
  assert.equal(assertMarketplaceExtensionName("a", "name"), "a");
  for (const bad of [
    "Hello",
    "-hello",
    "hello-",
    "hello--world",
    "hello_world",
    "hello world",
    "",
  ]) {
    assert.throws(() => assertMarketplaceExtensionName(bad, "name"), /kebab-case|non-empty/, bad);
  }
  const doc = validIndex();
  (doc["extensions"] as Record<string, unknown>[])[0]!["name"] = "Hello World";
  assert.throws(() => parseMarketplaceIndex(doc), /extensions\[0\]\.name.*kebab-case/);
});

test("duplicate entry names are rejected", () => {
  const doc = validIndex();
  (doc["extensions"] as Record<string, unknown>[]).push(validEntry());
  assert.throws(() => parseMarketplaceIndex(doc), /duplicates/);
});

test("resolveMarketplaceExtensionSource handles both forms and rejects unknown backends", () => {
  assert.deepEqual(resolveMarketplaceExtensionSource("./extensions/a", "source"), {
    kind: "local",
    path: "extensions/a",
  });
  assert.deepEqual(
    resolveMarketplaceExtensionSource({ source: "npm", package: "@s/a@1.2.3" }, "source"),
    { kind: "npm", packageName: "@s/a", version: "1.2.3" },
  );
  assert.throws(
    () => resolveMarketplaceExtensionSource({ source: "git", url: "x" }, "source"),
    /must be "npm"/,
  );
  assert.throws(() => resolveMarketplaceExtensionSource(42, "source"), /must be/);
});

test("parseNpmPackageSpecifier requires pinned name@x.y.z", () => {
  assert.deepEqual(parseNpmPackageSpecifier("@scope/name@1.2.3", "package"), {
    packageName: "@scope/name",
    version: "1.2.3",
  });
  assert.deepEqual(parseNpmPackageSpecifier("name@0.0.1", "package"), {
    packageName: "name",
    version: "0.0.1",
  });
  for (const bad of [
    "name",
    "name@latest",
    "name@^1.0.0",
    "name@1.0",
    "@scope/@1.0.0",
    "Na me@1.0.0",
  ]) {
    assert.throws(
      () => parseNpmPackageSpecifier(bad, "package"),
      /pinned|invalid|valid semver/,
      bad,
    );
  }
});

test("instruction contributions must agree with requestedCapabilities", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["manifest"] = {
    supportedHosts: ["cli"],
    requestedCapabilities: [],
    contributes: {
      skills: [
        {
          name: "example",
          displayName: { message: "skills.example.displayName" },
          summary: { message: "skills.example.summary" },
        },
      ],
    },
  };
  assert.throws(() => parseMarketplaceIndex(doc), /contributes\.skills but is missing skills/);
  entry["manifest"] = {
    supportedHosts: ["cli"],
    requestedCapabilities: ["mcp"],
  };
  assert.throws(() => parseMarketplaceIndex(doc), /declares the mcp capability but is missing/);
});

test("ui/cli/provider contributions must agree with ui/cli-ui/provider capabilities", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["manifest"] = {
    supportedHosts: ["desktop"],
    contributes: { ui: {} },
  };
  assert.throws(() => parseMarketplaceIndex(doc), /contributes\.ui but is missing ui/);
  entry["manifest"] = {
    supportedHosts: ["desktop"],
    requestedCapabilities: ["ui"],
    contributes: { ui: {} },
  };
  assert.equal(
    parseMarketplaceIndex(doc).extensions[0]!.manifest.contributes?.["ui"] !== undefined,
    true,
  );

  entry["manifest"] = {
    supportedHosts: ["cli", "desktop"],
    contributes: { providers: [] },
  };
  assert.throws(() => parseMarketplaceIndex(doc), /contributes\.providers but is missing provider/);
  entry["manifest"] = {
    supportedHosts: ["cli", "desktop"],
    requestedCapabilities: ["provider"],
  };
  assert.throws(
    () => parseMarketplaceIndex(doc),
    /declares the provider capability but is missing.*contributes\.providers/,
  );
  entry["manifest"] = {
    supportedHosts: ["cli", "desktop"],
    activationEvents: ["onStartup"],
    requestedCapabilities: ["provider"],
    contributes: { providers: [] },
  };
  assert.throws(
    () => parseMarketplaceIndex(doc),
    /Provider extensions must not declare "onStartup"/,
  );
});

test("locale catalogs must be complete and resolve every declared message", () => {
  const incomplete = validIndex();
  const entry = (incomplete["extensions"] as Record<string, unknown>[])[0]!;
  entry["messages"] = {
    "en-US": (entry["messages"] as Record<string, unknown>)["en-US"],
    "zh-Hans-CN": { metadata: { displayName: "你好" } },
  };
  assert.throws(() => parseMarketplaceIndex(incomplete), /same message keys/);

  const unknown = validIndex();
  const unknownEntry = (unknown["extensions"] as Record<string, unknown>[])[0]!;
  unknownEntry["displayName"] = { message: "metadata.missing" };
  assert.throws(() => parseMarketplaceIndex(unknown), /unknown message "metadata.missing"/);
});

test("locale catalogs preserve interpolation and rich-text placeholders", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  const english = structuredClone(
    (entry["messages"] as Record<string, unknown>)["en-US"] as Record<string, unknown>,
  );
  entry["messages"] = {
    "en-US": english,
    "zh-Hans-CN": structuredClone(english),
  };
  const localized = (entry["messages"] as Record<string, { metadata: { description: string } }>)[
    "zh-Hans-CN"
  ]!;
  localized.metadata.description = "你好 {{name}}";
  assert.throws(() => parseMarketplaceIndex(doc), /preserve interpolation variables/);
});

test("MCP requiresProviderInstance and authorization scope are parsed and validated", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["messages"] = {
    "en-US": {
      ...(entry["messages"] as Record<string, Record<string, unknown>>)["en-US"],
      mcp: { search: { displayName: "Provider Search" } },
      auth: { oauth: { displayName: "OAuth" } },
    },
  };
  entry["manifest"] = {
    supportedHosts: ["cli", "desktop"],
    requestedCapabilities: ["mcp"],
    contributes: {
      mcp: [
        {
          name: "search",
          displayName: { message: "mcp.search.displayName" },
          transport: "extension",
          requiresProviderInstance: "demo-provider",
        },
      ],
      authorizations: [
        {
          id: "oauth",
          displayName: { message: "auth.oauth.displayName" },
          action: "authorize",
          scope: "provider-instance",
          secretSlots: [],
        },
      ],
    },
  };
  const parsed = parseMarketplaceIndex(doc);
  assert.equal(
    parsed.extensions[0]?.manifest.contributes?.mcp?.[0]?.requiresProviderInstance,
    "demo-provider",
  );

  const badScopeDoc = structuredClone(doc);
  const badAuth = (
    (
      (badScopeDoc["extensions"] as Record<string, unknown>[])[0]!["manifest"] as Record<
        string,
        unknown
      >
    )["contributes"] as Record<string, unknown>
  )["authorizations"] as Record<string, unknown>[];
  badAuth[0]!["scope"] = "global";
  assert.throws(
    () => parseMarketplaceIndex(badScopeDoc),
    /authorizations\[0\]\.scope must be "extension" or "provider-instance"/,
  );
});

test("parseExtensionDump validates the install-record schema", () => {
  const dump = parseExtensionDump({
    ...validEntry(),
    schemaVersion: 1,
    sourceId: "built-in",
    icon: ".spirit/icon.svg",
    manifest: {
      supportedHosts: ["cli"],
      requestedCapabilities: ["skills"],
      contributes: (validEntry().manifest as Record<string, unknown>).contributes,
    },
  });
  assert.equal(dump.sourceId, "built-in");
  assert.equal(dump.name, "extension-hello");
  assert.equal(dump.icon, ".spirit/icon.svg");

  assert.throws(
    () => parseExtensionDump({ schemaVersion: 2, name: "x" }),
    /schemaVersion must be 1/,
  );
  assert.throws(
    () =>
      parseExtensionDump({
        ...validEntry(),
        schemaVersion: 1,
        manifest: { supportedHosts: ["cli"] },
      }),
    /sourceId must be a non-empty string/,
  );
});

test("parseSupportedHosts trims, deduplicates preserving order, and rejects invalid inputs", () => {
  assert.equal(MARKETPLACE_HOST_KINDS, EXTENSION_HOST_KINDS);
  assert.deepEqual(parseSupportedHosts([" desktop ", "cli", "desktop"], "supportedHosts"), [
    "desktop",
    "cli",
  ]);
  for (const invalid of [undefined, null, "cli", [], ["web"], [42], [""]]) {
    assert.throws(
      () => parseSupportedHosts(invalid, "manifest.supportedHosts"),
      /manifest\.supportedHosts/,
    );
  }
});

test("shared contribution presentation validators support default and custom text parsers", () => {
  const plainText = (value: unknown, fieldName: string): string => {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`${fieldName} must be a non-empty string.`);
    }
    return value.trim();
  };

  assert.deepEqual(
    parseMcpContributionPresentations(
      [
        {
          name: "demo",
          displayName: { message: "mcp.demo.displayName" },
          transport: "http",
          requiresProviderInstance: "demo-provider",
        },
      ],
      "contributes.mcp",
    ),
    [
      {
        name: "demo",
        displayName: { message: "mcp.demo.displayName" },
        transport: "http",
        requiresProviderInstance: "demo-provider",
      },
    ],
  );
  assert.deepEqual(
    parseMcpContributionPresentations(
      [{ name: "demo", displayName: "Demo MCP", transport: "stdio" }],
      "contributes.mcp",
      plainText,
    ),
    [{ name: "demo", displayName: "Demo MCP", transport: "stdio" }],
  );
  assert.throws(
    () => parseMcpContributionPresentations("bad", "contributes.mcp"),
    /contributes\.mcp must be an array\./,
  );
  assert.throws(
    () =>
      parseMcpContributionPresentations(
        [{ name: "demo", displayName: { message: "a" }, transport: "sse" }],
        "contributes.mcp",
      ),
    /transport must be "stdio", "http", or "extension"/,
  );

  assert.deepEqual(
    parseHookContributionPresentations(
      [{ event: "sessionStart", displayName: { message: "hooks.start" } }],
      "contributes.hooks",
    ),
    [{ event: "sessionStart", displayName: { message: "hooks.start" } }],
  );
  assert.deepEqual(
    parseHookContributionPresentations(
      [{ event: "sessionStart", displayName: "Session Start" }],
      "contributes.hooks",
      plainText,
    ),
    [{ event: "sessionStart", displayName: "Session Start" }],
  );
  assert.throws(
    () => parseHookContributionPresentations({}, "contributes.hooks"),
    /contributes\.hooks must be an array\./,
  );

  assert.deepEqual(
    parseSkillContributionPresentations(
      [
        {
          name: "demo-skill",
          displayName: { message: "skills.demo.title" },
          summary: { message: "skills.demo.summary" },
        },
      ],
      "contributes.skills",
    ),
    [
      {
        name: "demo-skill",
        displayName: { message: "skills.demo.title" },
        summary: { message: "skills.demo.summary" },
      },
    ],
  );
  assert.deepEqual(
    parseSkillContributionPresentations(
      [{ name: "demo-skill", displayName: "Demo Skill", summary: "Helps with demos." }],
      "contributes.skills",
      plainText,
    ),
    [{ name: "demo-skill", displayName: "Demo Skill", summary: "Helps with demos." }],
  );
  assert.throws(
    () => parseSkillContributionPresentations(null, "contributes.skills"),
    /contributes\.skills must be an array\./,
  );

  assert.deepEqual(
    parseRuleContributionPresentation(
      {
        displayName: { message: "rules.title" },
        summary: { message: "rules.summary" },
      },
      "contributes.rules",
    ),
    {
      displayName: { message: "rules.title" },
      summary: { message: "rules.summary" },
    },
  );
  assert.deepEqual(
    parseRuleContributionPresentation(
      { displayName: "Demo Rules", summary: "Rules summary." },
      "contributes.rules",
      plainText,
    ),
    { displayName: "Demo Rules", summary: "Rules summary." },
  );
  assert.throws(
    () => parseRuleContributionPresentation([], "contributes.rules"),
    /contributes\.rules must be an object\./,
  );
});
