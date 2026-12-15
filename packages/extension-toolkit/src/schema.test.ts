import assert from "node:assert/strict";
import { test } from "vitest";

import {
  EXTENSION_HOST_KINDS,
  MARKETPLACE_HOST_KINDS,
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
    entry["messages"] = {
      "en-US": english,
      ar: {
        ...structuredClone(english),
        tasks: {
          count_zero: "لا مهام في {{project}}",
          count_one: "مهمة واحدة في {{project}}",
          count_two: "مهمتان في {{project}}",
          count_few: "{{count}} مهام في {{project}}",
          count_many: "{{count}} مهمة في {{project}}",
          count_other: "{{count}} مهمة في {{project}}",
        },
      },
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
    return doc;
  };

  const parsed = parseMarketplaceIndex(withPlurals());
  assert.ok(parsed.extensions[0]?.messages["ar"]);
  assert.ok(parsed.extensions[0]?.messages["ru"]);

  // Rejects missing default plural form.
  const missingOther = withPlurals();
  const arTasksMissing = (
    (missingOther["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks;
  delete arTasksMissing["count_other"];
  assert.throws(() => parseMarketplaceIndex(missingOther), /same message keys/);

  // Rejects bare key alongside plural group.
  const bareKey = withPlurals();
  (
    (bareKey["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks["count"] = "{{count}} في {{project}}";
  assert.throws(() => parseMarketplaceIndex(bareKey), /same message keys/);

  // Rejects plural suffix for a base not declared as a plural group in defaultLocale.
  const unknownPluralBase = withPlurals();
  (
    (unknownPluralBase["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks["extra_few"] = "{{count}}";
  assert.throws(() => parseMarketplaceIndex(unknownPluralBase), /same message keys/);

  // Rejects bogus placeholder in plural variant.
  const bogusPlaceholder = withPlurals();
  (
    (bogusPlaceholder["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks["count_few"] = "{{count}} مهام في {{project}} {{bogus}}";
  assert.throws(() => parseMarketplaceIndex(bogusPlaceholder), /preserve interpolation variables/);

  // Rejects missing required non-count placeholder in plural variant.
  const missingProject = withPlurals();
  (
    (missingProject["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks["count_two"] = "مهمتان";
  assert.throws(() => parseMarketplaceIndex(missingProject), /preserve interpolation variables/);

  // Rejects missing {{count}} in open-ended plural forms (_few, _many, _other) when defaultLocale _other uses {{count}}.
  for (const openEndedForm of ["count_few", "count_many", "count_other"] as const) {
    const missingCount = withPlurals();
    (
      (missingCount["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
        string,
        { tasks: Record<string, string> }
      >
    )["ar"]!.tasks[openEndedForm] = "مهام في {{project}}";
    assert.throws(
      () => parseMarketplaceIndex(missingCount),
      /preserve interpolation variables/,
      `expected ${openEndedForm} without {{count}} to throw`,
    );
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

  // Other locales must not invent plural forms for non-plural status_other or standalone reason_other.
  const inventedStatusFew = structuredClone(statusDoc);
  (
    (inventedStatusFew["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      Record<string, unknown>
    >
  )["ar"]!["status_few"] = "حالات";
  assert.throws(() => parseMarketplaceIndex(inventedStatusFew), /same message keys/);

  const inventedReasonFew = structuredClone(statusDoc);
  (
    (inventedReasonFew["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      Record<string, unknown>
    >
  )["ar"]!["reason_few"] = "أسباب";
  assert.throws(() => parseMarketplaceIndex(inventedReasonFew), /same message keys/);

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

  const unbalancedExtraTag = structuredClone(richTextDoc);
  (
    (unbalancedExtraTag["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks["count_few"] = "<strong>{{count}}</strong><strong> مهام";
  assert.throws(
    () => parseMarketplaceIndex(unbalancedExtraTag),
    /preserve interpolation variables/,
  );

  const missingClosingTag = structuredClone(richTextDoc);
  (
    (missingClosingTag["extensions"] as Record<string, unknown>[])[0]!["messages"] as Record<
      string,
      { tasks: Record<string, string> }
    >
  )["ar"]!.tasks["count_other"] = "<strong>{{count}} مهمة";
  assert.throws(() => parseMarketplaceIndex(missingClosingTag), /preserve interpolation variables/);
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

  // Reject self-consumption
  const selfConsuming = validEntry();
  (selfConsuming["manifest"] as Record<string, unknown>)["exports"] = {
    "automations.engine": { version: "1.0.0" },
  };
  (selfConsuming["manifest"] as Record<string, unknown>)["consumes"] = {
    "automations.engine": "^1.0.0",
  };
  assert.throws(
    () => parseMarketplaceIndex({ ...validIndex(), extensions: [selfConsuming] }),
    /cannot both export and consume the same extension API: automations\.engine/,
  );

  // Reject invalid export version
  const badExportVersion = validEntry();
  (badExportVersion["manifest"] as Record<string, unknown>)["exports"] = {
    "automations.engine": { version: "1.0.0-alpha" },
  };
  assert.throws(
    () => parseMarketplaceIndex({ ...validIndex(), extensions: [badExportVersion] }),
    /without pre-release/,
  );

  // Reject invalid consumes range (shorthand and object)
  const badConsumeRange = validEntry();
  (badConsumeRange["manifest"] as Record<string, unknown>)["consumes"] = {
    "storage.cache": "invalid-range",
  };
  assert.throws(
    () => parseMarketplaceIndex({ ...validIndex(), extensions: [badConsumeRange] }),
    /valid semver range/,
  );

  const badConsumeObjectRange = validEntry();
  (badConsumeObjectRange["manifest"] as Record<string, unknown>)["consumes"] = {
    "storage.cache": { range: "1.0.0 ||", optional: true },
  };
  assert.throws(
    () => parseMarketplaceIndex({ ...validIndex(), extensions: [badConsumeObjectRange] }),
    /valid semver range/,
  );

  const badConsumeOptional = validEntry();
  (badConsumeOptional["manifest"] as Record<string, unknown>)["consumes"] = {
    "storage.cache": { range: "^1.0.0", optional: "yes" },
  };
  assert.throws(
    () => parseMarketplaceIndex({ ...validIndex(), extensions: [badConsumeOptional] }),
    /optional must be a boolean/,
  );
});
