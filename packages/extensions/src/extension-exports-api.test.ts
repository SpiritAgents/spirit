import assert from "node:assert/strict";
import { test } from "vitest";

import { parseExtensionDump } from "@spiritagent/extension-toolkit";
import { localizedTestPackage } from "@spiritagent/extension-toolkit/test-localization";

import { buildHostExtensionManifestFromDump } from "./index.js";

test("buildHostExtensionManifestFromDump normalizes manifest.exports and manifest.consumes without extra capabilities", async () => {
  const dump = parseExtensionDump({
    schemaVersion: 1,
    name: "consumer-ext",
    version: "1.0.0",
    sourceId: "personal",
    ...localizedTestPackage("Consumer", "Consumes versioned APIs.", {
      supportedHosts: ["desktop", "cli"],
      exports: {
        "consumer.bridge": { version: "2.1.0" },
      },
      consumes: {
        "automations.engine": "^1.0.0",
        "optional.service": { range: "~2.3.0", optional: true },
        "required.service": { range: ">=1.0.0 <2.0.0" },
      },
    }),
  });

  const manifest = await buildHostExtensionManifestFromDump(dump);
  assert.deepEqual(manifest.exports, {
    "consumer.bridge": { version: "2.1.0" },
  });
  assert.deepEqual(manifest.consumes, {
    "automations.engine": { range: "^1.0.0", optional: false },
    "optional.service": { range: "~2.3.0", optional: true },
    "required.service": { range: ">=1.0.0 <2.0.0", optional: false },
  });
  assert.equal(manifest.requestedCapabilities, undefined);
});

test("buildHostExtensionManifestFromDump rejects self-consumption and invalid api declarations", async () => {
  const baseDump = parseExtensionDump({
    schemaVersion: 1,
    name: "sample-ext",
    version: "1.0.0",
    sourceId: "personal",
    ...localizedTestPackage("Sample", "Sample extension.", {
      supportedHosts: ["desktop"],
    }),
  });

  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        ...baseDump,
        manifest: {
          ...baseDump.manifest,
          exports: { "sample.api": { version: "1.0.0" } },
          consumes: { "sample.api": "^1.0.0" },
        },
      }),
    /cannot both export and consume the same extension API: sample\.api/,
  );

  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        ...baseDump,
        manifest: {
          ...baseDump.manifest,
          exports: { invalid: { version: "1.0.0" } },
        },
      }),
    /dot-namespaced/,
  );

  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        ...baseDump,
        manifest: {
          ...baseDump.manifest,
          consumes: { "sample.api": "not-a-range" },
        },
      }),
    /valid semver range/,
  );
});
