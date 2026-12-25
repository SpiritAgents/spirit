import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import type {
  ProviderInspectedInstanceDto,
  ProviderListInstancesResponse,
} from "@spiritagent/api/types";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import { loadConfig, setSpiritDataDirOverride } from "@spiritagent/sessions/host/storage";

import { backgroundModelIssue } from "./provider-readiness.js";
import { ProvidersConfigController } from "./service/providers-config-controller.js";
import { RuntimeController } from "./service/runtime-controller.js";
import type { HostState, WorkbenchServiceContext } from "./service/service-context.js";

const tempDirs: string[] = [];
afterEach(async () => {
  setSpiritDataDirOverride(undefined);
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

function makeInstance(
  overrides: Partial<ProviderInspectedInstanceDto> = {},
): ProviderInspectedInstanceDto {
  return {
    id: "studio",
    extensionId: "built-in/custom",
    provider: "custom",
    enabled: true,
    status: "ready",
    credentialsConfigured: true,
    contribution: {
      extensionId: "built-in/custom",
      providerId: "custom",
      displayName: "Custom",
      defaultDisplayName: "Custom",
      iconMonochrome: false,
      featured: false,
      capabilities: ["chat"],
      models: { catalog: false, manual: true },
      credentialSlots: [],
      connectForm: { fields: [] },
      catalogTtlMs: 60_000,
    },
    configErrors: [],
    models: [
      {
        name: "studio-pro",
        inCatalog: false,
        isManual: true,
        profile: undefined,
        profileSource: "unknown",
      },
    ],
    ...overrides,
  };
}

describe("Workbench provider readiness parity (send gate & background preflight)", () => {
  const cases: Array<{
    name: string;
    instance?: ProviderInspectedInstanceDto;
    modelRef: { providerId: string; name: string };
    expectedReady: boolean;
    expectedErrorMatch?: RegExp;
  }> = [
    {
      name: "missing credentials",
      instance: makeInstance({ credentialsConfigured: false }),
      modelRef: { providerId: "studio", name: "studio-pro" },
      expectedReady: false,
      expectedErrorMatch: /missing credentials/,
    },
    {
      name: "configured credentials",
      instance: makeInstance(),
      modelRef: { providerId: "studio", name: "studio-pro" },
      expectedReady: true,
    },
    {
      name: "missing model on ready credentialed instance",
      instance: makeInstance(),
      modelRef: { providerId: "studio", name: "nonexistent-model" },
      expectedReady: false,
      expectedErrorMatch: /missing model/,
    },
    {
      name: "disabled operation on a credentialed model",
      instance: makeInstance({
        models: [
          {
            name: "studio-pro",
            inCatalog: false,
            isManual: true,
            profile: { name: "studio-pro", capabilities: [], source: "user" },
            profileSource: "user",
          },
        ],
      }),
      modelRef: { providerId: "studio", name: "studio-pro" },
      expectedReady: false,
      expectedErrorMatch: /missing model/,
    },
    {
      name: "disabled instance",
      instance: makeInstance({
        enabled: false,
        status: "unavailable",
        unavailableReason: "instance-disabled",
        unavailableDetail: "Disabled by user",
      }),
      modelRef: { providerId: "studio", name: "studio-pro" },
      expectedReady: false,
      expectedErrorMatch: /missing model \(Disabled by user\)/,
    },
  ];

  for (const testCase of cases) {
    it(`agrees on ${testCase.name}`, async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-readiness-"));
      tempDirs.push(dir);
      setSpiritDataDirOverride(dir);
      const config = await loadConfig();
      config.activeModel = testCase.modelRef;
      await writeFile(
        path.join(dir, "config.json"),
        JSON.stringify({
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [
            {
              id: testCase.modelRef.providerId,
              extensionId: "built-in/custom",
              provider: "custom",
              config: {},
              manualModels: [{ name: testCase.modelRef.name }],
            },
          ],
          activeModel: testCase.modelRef,
        }),
      );

      const listResponse: ProviderListInstancesResponse = {
        instances: testCase.instance ? [testCase.instance] : [],
      };

      const issue = backgroundModelIssue({
        instances: listResponse.instances,
        modelRef: testCase.modelRef,
        missingModelMessage: "missing model",
        missingCredentialMessage: "missing credentials",
      });
      if (testCase.expectedReady) {
        assert.equal(issue, undefined);
      } else {
        assert.ok(testCase.expectedErrorMatch);
        assert.match(issue ?? "", testCase.expectedErrorMatch);
      }

      const runtimeCtx = {
        providers: {
          providerListInstances: async () => listResponse,
        },
      } as unknown as WorkbenchServiceContext;
      const runtimeController = new RuntimeController(runtimeCtx);
      const sendGateReadyFromRuntime: boolean = await (
        runtimeController as any
      ).fetchActiveApiKeyReadiness(testCase.modelRef);
      assert.equal(sendGateReadyFromRuntime, testCase.expectedReady);

      let sendGateReadyFromBusySync: boolean | undefined;
      const activeBundle = {
        id: "b1",
        activeModel: testCase.modelRef,
      } as SessionBundle;
      const state = {
        workspaceRoot: dir,
        workspaceBinding: "project" as const,
        config,
      } as HostState;
      const providerCtx = {
        sessionRegistry: {
          getActive: () => activeBundle,
          activeSessionId: () => activeBundle.id,
        },
        state: () => state,
        requireState: () => state,
        activeBundle: () => activeBundle,
        isActiveRuntimeBusy: () => true,
        setActiveApiKeyConfigured: (ready: boolean) => {
          sendGateReadyFromBusySync = ready;
        },
        runSerialized: async <T>(work: () => Promise<T>) => work(),
        runtime: {
          refreshRuntime: async () => {},
          refreshActiveModelTransportConfig: async () => {},
          emitLiveSnapshotUpdate: () => {},
        },
      } as unknown as WorkbenchServiceContext;
      const providerController = new ProvidersConfigController(providerCtx);
      try {
        vi.spyOn(providerController, "callDaemonProviderRpc").mockImplementation(async (method) => {
          if (method === "provider.connect") {
            return {
              instance: {
                id: "studio",
                extensionId: "built-in/custom",
                provider: "custom",
                config: {},
              },
            };
          }
          if (method === "provider.listInstances") {
            return listResponse;
          }
          throw new Error(`Unexpected RPC: ${method}`);
        });

        await providerController.providerConnect({
          extensionId: "built-in/custom",
          providerId: "custom",
          instanceId: "studio",
          manualModels: [],
        });
        assert.equal(sendGateReadyFromBusySync, testCase.expectedReady);
      } finally {
        providerController.shutdown();
      }
    });
  }
});
