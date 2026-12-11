import assert from "node:assert/strict";
import { test } from "vitest";

import type { HostExtensionManager, HostInstalledExtension } from "@spiritagent/extensions";

import {
  findProviderContribution,
  resolveProviderContribution,
  resolveProviderContributionFromExtension,
  tryResolveProviderContribution,
} from "./contribution.js";
import { ProviderInstanceUnavailableError } from "./errors.js";

function fakeExtension(
  id: string,
  enabled: boolean,
  providerIds: string[],
): HostInstalledExtension {
  return {
    id,
    enabled,
    directoryPath: "/fake",
    installedAtUnixMs: 1,
    manifest: {
      name: id,
      version: "1.0.0",
      contributes: {
        providers: providerIds.map((providerId) => ({
          id: providerId,
          displayName: providerId,
          icon: { type: "file" as const, path: "icon.svg" },
          capabilities: ["chat" as const],
          models: { catalog: false, manual: true },
          credentialSlots: [],
          connectForm: { fields: [] },
        })),
      },
    },
  } as unknown as HostInstalledExtension;
}

test("resolveProviderContribution handles missing, disabled, contribution-missing, and ok states", async () => {
  const extensions = new Map<string, HostInstalledExtension>([
    ["built-in/enabled-ext", fakeExtension("built-in/enabled-ext", true, ["demo"])],
    ["built-in/disabled-ext", fakeExtension("built-in/disabled-ext", false, ["demo"])],
  ]);

  const manager: Pick<HostExtensionManager, "get"> = {
    async get(id) {
      return extensions.get(id);
    },
  };

  assert.equal(
    findProviderContribution(extensions.get("built-in/enabled-ext"), "demo")?.id,
    "demo",
  );
  assert.equal(
    findProviderContribution(extensions.get("built-in/enabled-ext"), "other"),
    undefined,
  );

  const missing = await tryResolveProviderContribution(manager, {
    extensionId: "built-in/absent",
    providerId: "demo",
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.reason, "extension-missing");
  }

  await assert.rejects(
    () =>
      resolveProviderContribution(manager, {
        extensionId: "built-in/absent",
        providerId: "demo",
        instanceId: "inst-1",
      }),
    (err: unknown) =>
      err instanceof ProviderInstanceUnavailableError &&
      err.instanceId === "inst-1" &&
      err.reason === "extension-missing",
  );

  const disabled = resolveProviderContributionFromExtension(
    extensions.get("built-in/disabled-ext"),
    "built-in/disabled-ext",
    "demo",
  );
  assert.equal(disabled.ok, false);
  if (!disabled.ok) {
    assert.equal(disabled.reason, "extension-disabled");
    assert.equal(disabled.contribution?.id, "demo");
  }

  await assert.rejects(
    () =>
      resolveProviderContribution(manager, {
        extensionId: "built-in/disabled-ext",
        providerId: "demo",
      }),
    (err: unknown) =>
      err instanceof ProviderInstanceUnavailableError &&
      err.instanceId === "demo" &&
      err.reason === "extension-disabled",
  );

  await assert.rejects(
    () =>
      resolveProviderContribution(manager, {
        extensionId: "built-in/enabled-ext",
        providerId: "other",
        instanceId: "inst-2",
      }),
    (err: unknown) =>
      err instanceof ProviderInstanceUnavailableError &&
      err.instanceId === "inst-2" &&
      err.reason === "contribution-missing",
  );

  const resolved = await resolveProviderContribution(manager, {
    extensionId: "built-in/enabled-ext",
    providerId: "demo",
    instanceId: "inst-3",
  });
  assert.equal(resolved.extension.id, "built-in/enabled-ext");
  assert.equal(resolved.contribution.id, "demo");
});
