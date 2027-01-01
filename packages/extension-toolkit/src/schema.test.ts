import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assertExtensionApiId,
  assertMarketplaceExtensionName,
  normalizeManifestConsumes,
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

test("text of search contributions must be message references", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  const text = { message: "metadata.displayName" };
  const parse = (search: Record<string, unknown>) => {
    entry["manifest"] = {
      supportedHosts: ["desktop"],
      requestedCapabilities: ["ui"],
      contributes: { ui: { search: [{ id: "notes", name: text, ...search }] } },
    };
    return parseMarketplaceIndex(doc);
  };
  const item = { id: "archive", title: text };
  parse({ placeholder: text, items: [{ ...item, keywords: [text] }] });
  assert.throws(() => parse({ name: "Notes" }), /search\[0\]\.name/);
  assert.throws(() => parse({ placeholder: "Find" }), /search\[0\]\.placeholder/);
  assert.throws(() => parse({ items: [{ ...item, title: "A" }] }), /items\[0\]\.title/);
  assert.throws(() => parse({ items: [{ ...item, keywords: ["a"] }] }), /keywords\[0\]/);
  assert.throws(
    () => parse({ items: [{ ...item, submenu: { placeholder: "A" } }] }),
    /submenu\.placeholder/,
  );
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

test("locale catalogs compare placeholder multiplicity independently of word order", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  const english = (entry["messages"] as Record<string, Record<string, unknown>>)["en-US"]!;
  english["summary"] = "<strong>{{name}}</strong> in {{project}} by {{name}}";
  const localized = { ...english, summary: "{{project}} <strong>{{name}}</strong> {{name}}" };
  entry["messages"] = { fr: localized, "en-US": english };
  assert.ok(parseMarketplaceIndex(doc).extensions[0]?.messages["fr"]);

  localized.summary = "{{name}} <strong>{{project}}</strong> {{project}}";
  assert.throws(() => parseMarketplaceIndex(doc), /fr.summary must preserve interpolation/);
});

test("the default locale also enforces the count required by open-ended plural forms", () => {
  const doc = validIndex();
  const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
  const english = (entry["messages"] as Record<string, Record<string, unknown>>)["en-US"]!;
  english["tasks"] = { count_few: "A few tasks", count_other: "{{count}} tasks" };
  assert.throws(
    () => parseMarketplaceIndex(doc),
    /en-US.tasks.count_few must preserve interpolation/,
  );
});

test("locale catalogs accept CLDR plural variants for plural groups while rejecting invalid keys and placeholders", () => {
  const withPlurals = () => {
    const doc = validIndex();
    const entry = (doc["extensions"] as Record<string, unknown>[])[0]!;
    const english = structuredClone(
      (entry["messages"] as Record<string, Record<string, unknown>>)["en-US"]!,
    );
    english["tasks"] = {
      count_one: "{{count}} task in {{project}}",
      count_other: "{{count}} tasks in {{project}}",
    };
    const tasks: Record<string, string> = {
      count_zero: "لا مهام في {{project}}",
      count_one: "مهمة واحدة في {{project}}",
      count_two: "مهمتان في {{project}}",
      count_few: "{{count}} مهام في {{project}}",
      count_many: "{{count}} مهمة في {{project}}",
      count_other: "{{count}} مهمة في {{project}}",
    };
    entry["messages"] = {
      "en-US": english,
      ar: { ...english, tasks },
      ru: {
        ...structuredClone(english),
        tasks: {
          count_one: "{{count}} задача в {{project}}",
          count_few: "{{count}} задачи в {{project}}",
          count_many: "{{count}} задач в {{project}}",
          count_other: "{{count}} задач в {{project}}",
        },
      },
    };
    return { doc, tasks };
  };

  const parsed = parseMarketplaceIndex(withPlurals().doc);
  assert.ok(parsed.extensions[0]?.messages["ar"]);
  assert.ok(parsed.extensions[0]?.messages["ru"]);

  const { doc, tasks } = withPlurals();
  delete tasks["count_other"];
  assert.throws(() => parseMarketplaceIndex(doc), /same message keys/);
  for (const [key, value, error] of [
    ["count", "{{count}} في {{project}}", /same message keys/],
    ["extra_few", "{{count}}", /same message keys/],
    ["count_few", "{{count}} مهام في {{project}} {{bogus}}", /preserve interpolation variables/],
    ["count_two", "مهمتان", /preserve interpolation variables/],
    ["count_few", "مهام في {{project}}", /preserve interpolation variables/],
    ["count_many", "مهام في {{project}}", /preserve interpolation variables/],
    ["count_other", "مهام في {{project}}", /preserve interpolation variables/],
  ] as const) {
    const invalid = withPlurals();
    invalid.tasks[key] = value;
    assert.throws(() => parseMarketplaceIndex(invalid.doc), error, key);
  }
});

test("locale catalogs preserve non-plural suffix keys and check rich-text tag multiplicity in plurals", () => {
  // Non-plural catalog with bare key + _other key (e.g. status + status_other) must remain valid.
  const statusDoc = validIndex();
  const statusEntry = (statusDoc["extensions"] as Record<string, unknown>[])[0]!;
  const statusEn = structuredClone(
    (statusEntry["messages"] as Record<string, Record<string, unknown>>)["en-US"]!,
  );
  statusEn["status"] = "Status";
  statusEn["status_other"] = "Other status";
  statusEn["reason_other"] = "Other reason";
  statusEntry["messages"] = {
    "en-US": statusEn,
    ar: {
      ...structuredClone(statusEn),
      status: "الحالة",
      status_other: "حالة أخرى",
      reason_other: "سبب آخر",
    },
  };
  assert.ok(parseMarketplaceIndex(statusDoc).extensions[0]?.messages["ar"]);

  for (const extra of ["status_few", "reason_few"]) {
    const invalid = structuredClone(statusDoc);
    const entry = (invalid["extensions"] as Record<string, unknown>[])[0]!;
    const messages = entry["messages"] as Record<string, Record<string, unknown>>;
    messages["ar"]![extra] = "حالات";
    assert.throws(() => parseMarketplaceIndex(invalid), /same message keys/);
  }

  // A single _other key containing {{count}} still forms a valid plural group (e.g. zh defaultLocale).
  const singleOtherPluralDoc = validIndex();
  const singleOtherEntry = (singleOtherPluralDoc["extensions"] as Record<string, unknown>[])[0]!;
  const zhDefault = structuredClone(
    (singleOtherEntry["messages"] as Record<string, Record<string, unknown>>)["en-US"]!,
  );
  zhDefault["items"] = { total_other: "{{count}} 项" };
  singleOtherEntry["defaultLocale"] = "zh-Hans-CN";
  singleOtherEntry["messages"] = {
    "zh-Hans-CN": zhDefault,
    "en-US": {
      ...structuredClone(zhDefault),
      items: {
        total_one: "1 item",
        total_other: "{{count}} items",
      },
    },
  };
  assert.ok(parseMarketplaceIndex(singleOtherPluralDoc).extensions[0]?.messages["en-US"]);

  // Plural validation enforces token multiplicity (e.g. rejects unbalanced extra <strong> tags).
  const richTextDoc = validIndex();
  const richTextEntry = (richTextDoc["extensions"] as Record<string, unknown>[])[0]!;
  const richEn = structuredClone(
    (richTextEntry["messages"] as Record<string, Record<string, unknown>>)["en-US"]!,
  );
  richEn["tasks"] = {
    count_one: "<strong>{{count}}</strong> task",
    count_other: "<strong>{{count}}</strong> tasks",
  };
  richTextEntry["messages"] = {
    "en-US": richEn,
    ar: {
      ...structuredClone(richEn),
      tasks: {
        count_one: "<strong>مهمة واحدة</strong>",
        count_few: "<strong>{{count}}</strong> مهام",
        count_other: "<strong>{{count}}</strong> مهمة",
      },
    },
  };
  assert.ok(parseMarketplaceIndex(richTextDoc).extensions[0]?.messages["ar"]);

  for (const invalid of ["<strong>{{count}}</strong><strong> مهام", "<strong>{{count}} مهمة"]) {
    const messages = richTextEntry["messages"] as Record<string, { tasks: Record<string, string> }>;
    messages["ar"]!.tasks["count_few"] = invalid;
    assert.throws(() => parseMarketplaceIndex(richTextDoc), /preserve interpolation variables/);
  }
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

test("contribution parsers reject invalid shapes and support localized display names", () => {
  const parsed = parseMcpContributionPresentations(
    [{ name: "demo", displayName: "  Demo  ", transport: "stdio" }],
    "contributes.mcp",
    (value) => String(value).trim(),
  );
  assert.equal(parsed[0]?.displayName, "Demo");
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

  assert.throws(
    () => parseHookContributionPresentations({}, "contributes.hooks"),
    /contributes\.hooks must be an array\./,
  );

  assert.throws(
    () => parseSkillContributionPresentations(null, "contributes.skills"),
    /contributes\.skills must be an array\./,
  );

  assert.throws(
    () => parseRuleContributionPresentation([], "contributes.rules"),
    /contributes\.rules must be an object\./,
  );
});

test("manifest.exports and manifest.consumes validate apiId, versions, ranges, and self-consumption", () => {
  assert.equal(assertExtensionApiId("automations.engine", "apiId"), "automations.engine");
  assert.equal(assertExtensionApiId("my-ext.v1.api-core", "apiId"), "my-ext.v1.api-core");
  for (const badId of [
    "",
    "automations",
    ".automations.engine",
    "automations.engine.",
    "automations..engine",
    "Automations.engine",
    "automations.my_api",
    "automations.-engine",
    " automations.engine",
  ]) {
    assert.throws(() => assertExtensionApiId(badId, "apiId"), /dot-namespaced/, badId);
  }

  const entry = validEntry();
  (entry["manifest"] as Record<string, unknown>)["exports"] = {
    "automations.engine": { version: "1.2.3" },
  };
  (entry["manifest"] as Record<string, unknown>)["consumes"] = {
    "storage.cache": "^1.0.0",
    "telemetry.metrics": { range: ">=2.0.0 <3.0.0", optional: true },
  };

  const index = parseMarketplaceIndex({ ...validIndex(), extensions: [entry] });
  assert.deepEqual(index.extensions[0]?.manifest.exports, {
    "automations.engine": { version: "1.2.3" },
  });
  assert.deepEqual(index.extensions[0]?.manifest.consumes, {
    "storage.cache": "^1.0.0",
    "telemetry.metrics": { range: ">=2.0.0 <3.0.0", optional: true },
  });

  assert.deepEqual(
    normalizeManifestConsumes(
      {
        "storage.cache": "^1.0.0",
        "telemetry.metrics": { range: ">=2.0.0 <3.0.0", optional: true },
        "billing.client": { range: "~1.4.0" },
      },
      "manifest.consumes",
    ),
    {
      "storage.cache": { range: "^1.0.0", optional: false },
      "telemetry.metrics": { range: ">=2.0.0 <3.0.0", optional: true },
      "billing.client": { range: "~1.4.0", optional: false },
    },
  );

  for (const [invalid, error] of [
    [{ consumes: { "automations.engine": "^1.0.0" } }, /cannot both export and consume/],
    [{ exports: { "automations.engine": { version: "1.0.0-alpha" } } }, /without pre-release/],
    [{ consumes: { "storage.cache": "invalid-range" } }, /valid semver range/],
    [
      { consumes: { "storage.cache": { range: "1.0.0 ||", optional: true } } },
      /valid semver range/,
    ],
    [
      { consumes: { "storage.cache": { range: "^1.0.0", optional: "yes" } } },
      /optional must be a boolean/,
    ],
  ] as const) {
    const manifest = { ...(entry["manifest"] as Record<string, unknown>), ...invalid };
    assert.throws(
      () => parseMarketplaceIndex({ ...validIndex(), extensions: [{ ...entry, manifest }] }),
      error,
    );
  }
});
