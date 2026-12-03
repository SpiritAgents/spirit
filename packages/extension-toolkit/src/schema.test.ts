import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assertMarketplaceExtensionName,
  parseExtensionDump,
  parseMarketplaceIndex,
  parseMarketplaceIndexText,
  parseNpmPackageSpecifier,
  resolveMarketplaceExtensionSource,
} from "./schema.js";

function validEntry(): Record<string, unknown> {
  return {
    name: "extension-hello",
    version: "1.0.0",
    source: { source: "npm", package: "@spiritagents/extension-hello@1.0.0" },
    icon: "extensions/extension-hello/icon.svg",
    defaultLocale: "en",
    messages: {
      en: {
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
    reviewStatus: "verified",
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

test("parseMarketplaceIndex accepts the spec example shape", () => {
  const index = parseMarketplaceIndex(validIndex());
  assert.equal(index.name, "spirit-official");
  assert.equal(index.displayName, "Spirit Official");
  assert.equal(index.owner?.url, "https://spirit.dev");
  assert.equal(index.owner?.email, "support@spirit.dev");
  assert.equal(index.extensions.length, 1);
  const entry = index.extensions[0]!;
  assert.equal(entry.name, "extension-hello");
  assert.equal(entry.version, "1.0.0");
  assert.deepEqual(entry.source, {
    source: "npm",
    package: "@spiritagents/extension-hello@1.0.0",
  });
  assert.equal(entry.icon, "extensions/extension-hello/icon.svg");
  assert.equal(entry.reviewStatus, "verified");
  assert.equal(entry.featured, true);
  assert.deepEqual(entry.author, { name: "Spirit", email: "support@spirit.dev" });
  assert.deepEqual(entry.keywords, [
    { message: "metadata.keywords.example" },
    { message: "metadata.keywords.smoke" },
  ]);
  assert.equal(entry.homepage, "https://spirit.dev/extensions/extension-hello");
  assert.deepEqual(entry.manifest.supportedHosts, ["cli", "desktop"]);
  assert.deepEqual(entry.manifest.requestedCapabilities, ["skills"]);
  assert.equal(entry.manifest.contributes?.skills?.[0]?.name, "example");
});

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

test("parseMarketplaceIndexText parses raw JSON", () => {
  const index = parseMarketplaceIndexText(JSON.stringify(validIndex()));
  assert.equal(index.name, "spirit-official");
  assert.throws(() => parseMarketplaceIndexText("{ nope"), /not valid JSON/);
});

test("schemaVersion must be 1", () => {
  const doc = validIndex();
  doc["schemaVersion"] = 2;
  assert.throws(() => parseMarketplaceIndex(doc), /schemaVersion must be 1/);
  assert.throws(() => parseMarketplaceIndex("nope"), /must be an object/);
});

test("registry name must be kebab-case", () => {
  const doc = validIndex();
  doc["name"] = "Spirit_Official";
  assert.throws(() => parseMarketplaceIndex(doc), /kebab-case/);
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

test("entry version must be strict semver without pre-release", () => {
  const doc = validIndex();
  (doc["extensions"] as Record<string, unknown>[])[0]!["version"] = "1.0.0-beta";
  assert.throws(() => parseMarketplaceIndex(doc), /extensions\[0\]\.version/);
});

test("duplicate entry names are rejected", () => {
  const doc = validIndex();
  (doc["extensions"] as Record<string, unknown>[]).push(validEntry());
  assert.throws(() => parseMarketplaceIndex(doc), /duplicates/);
});

test("reviewStatus defaults to unverified and rejects unknown values", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  delete entry["reviewStatus"];
  assert.equal(parseMarketplaceIndex(doc).extensions[0]!.reviewStatus, "unverified");
  entry["reviewStatus"] = "approved";
  assert.throws(() => parseMarketplaceIndex(doc), /reviewStatus must be one of/);
});

test("local source string is validated as a registry-relative path", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["source"] = "./extensions/extension-hello";
  const parsed = parseMarketplaceIndex(doc);
  assert.equal(parsed.extensions[0]!.source, "extensions/extension-hello");
  entry["source"] = "../escape";
  assert.throws(() => parseMarketplaceIndex(doc), /\.\./);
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

test("icon must be a registry-relative SVG path", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["icon"] = "extensions/a/icon.png";
  assert.throws(() => parseMarketplaceIndex(doc), /SVG/);
  entry["icon"] = "/abs/icon.svg";
  assert.throws(() => parseMarketplaceIndex(doc), /absolute/);
});

test("manifest requires non-empty supportedHosts of known kinds", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["manifest"] = { ...(entry["manifest"] as object), supportedHosts: [] };
  assert.throws(() => parseMarketplaceIndex(doc), /supportedHosts must be a non-empty array/);
  entry["manifest"] = { ...(entry["manifest"] as object), supportedHosts: ["web"] };
  assert.throws(() => parseMarketplaceIndex(doc), /supportedHosts\[0\]/);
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

test("displayName and description are required list-level metadata", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  delete entry["displayName"];
  assert.throws(() => parseMarketplaceIndex(doc), /displayName must be a message reference/);
  entry["displayName"] = { message: "metadata.displayName" };
  delete entry["description"];
  assert.throws(() => parseMarketplaceIndex(doc), /description must be a message reference/);
});

test("locale catalogs must be complete and resolve every declared message", () => {
  const incomplete = validIndex();
  const entry = (incomplete["extensions"] as Record<string, unknown>[])[0]!;
  entry["messages"] = {
    en: (entry["messages"] as Record<string, unknown>).en,
    "zh-CN": { metadata: { displayName: "你好" } },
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
    (entry["messages"] as Record<string, unknown>).en as Record<string, unknown>,
  );
  entry["messages"] = {
    en: english,
    "zh-CN": structuredClone(english),
  };
  const localized = (entry["messages"] as Record<string, { metadata: { description: string } }>)[
    "zh-CN"
  ]!;
  localized.metadata.description = "你好 {{name}}";
  assert.throws(() => parseMarketplaceIndex(doc), /preserve interpolation variables/);
});

test("categories use the Spirit taxonomy instead of extension-authored labels", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["category"] = "providers";
  assert.equal(parseMarketplaceIndex(doc).extensions[0]?.category, "providers");
  entry["category"] = "developer-tools";
  assert.throws(() => parseMarketplaceIndex(doc), /category must be one of: development/);
});

test("manifest presentation fields reject literal copy before host parsing", () => {
  const tabDoc = validIndex();
  const tabEntry = (tabDoc["extensions"] as Record<string, unknown>[])[0]!;
  tabEntry["manifest"] = {
    supportedHosts: ["desktop"],
    requestedCapabilities: ["ui"],
    contributes: { ui: { tabs: [{ id: "main", name: "Main" }] } },
  };
  assert.throws(() => parseMarketplaceIndex(tabDoc), /tabs\[0\]\.name must be a message reference/);

  const settingsDoc = validIndex();
  const settingsEntry = (settingsDoc["extensions"] as Record<string, unknown>[])[0]!;
  settingsEntry["manifest"] = {
    ...(settingsEntry["manifest"] as Record<string, unknown>),
    settingsSchema: [{ key: "demo", type: "string", title: "Literal title" }],
  };
  assert.throws(() => parseMarketplaceIndex(settingsDoc), /settingsSchema\[0\]\.title/);

  const providerDoc = validIndex();
  const providerEntry = (providerDoc["extensions"] as Record<string, unknown>[])[0]!;
  providerEntry["manifest"] = {
    supportedHosts: ["cli", "desktop"],
    requestedCapabilities: ["provider"],
    contributes: {
      providers: [
        {
          id: "demo",
          displayName: "Literal Provider",
          connectForm: { fields: [] },
        },
      ],
    },
  };
  assert.throws(
    () => parseMarketplaceIndex(providerDoc),
    /providers\[0\]\.displayName must be a message reference/,
  );

  const connectFieldDoc = validIndex();
  const connectFieldEntry = (connectFieldDoc["extensions"] as Record<string, unknown>[])[0]!;
  connectFieldEntry["manifest"] = {
    supportedHosts: ["cli", "desktop"],
    requestedCapabilities: ["provider"],
    contributes: {
      providers: [
        {
          id: "demo",
          displayName: { message: "metadata.displayName" },
          connectForm: {
            fields: [
              {
                key: "apiKey",
                kind: "secret",
                target: "credential",
                label: "Literal Label",
              },
            ],
          },
        },
      ],
    },
  };
  assert.throws(
    () => parseMarketplaceIndex(connectFieldDoc),
    /connectForm\.fields\[0\]\.label must be a message reference/,
  );
});

test("MCP requiresProviderInstance and authorization scope are parsed and validated", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  entry["messages"] = {
    en: {
      ...(entry["messages"] as Record<string, Record<string, unknown>>).en,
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

test("secretSlots is a string-only private storage declaration", () => {
  const doc = validIndex();
  const entries = doc.extensions as Array<Record<string, unknown>>;
  const manifest = entries[0]!.manifest as Record<string, unknown>;
  manifest.secretSlots = ["oauthAccessToken", "privateKey"];
  const parsed = parseMarketplaceIndex(doc);
  assert.deepEqual(parsed.extensions[0]?.manifest.secretSlots, ["oauthAccessToken", "privateKey"]);

  manifest.secretSlots = [{ key: "oauthAccessToken", title: "OAuth" }];
  assert.throws(() => parseMarketplaceIndex(doc), /secretSlots must be an array of strings/);
});
