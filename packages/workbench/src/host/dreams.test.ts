import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { createHostDreamStore } from "@spiritagent/automations";
import { runWithSpiritDataDir } from "@spiritagent/sessions/host/storage";

import { buildDreamContextText } from "./dreams.js";

test("dream context contains branch summaries without their full details", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dreams-"));
  try {
    const scope = { workspaceRoot: dir, gitBranch: "main" };
    const store = createHostDreamStore({ spiritDataDir: dir, scope });
    const dream = {
      title: "Route selection",
      summary: "Use the shared router.",
      details: "The entry point calls the router after startup.",
    };
    await store.record(dream);
    await runWithSpiritDataDir(dir, async () => {
      const context = await buildDreamContextText(scope);
      assert.ok(context.includes(dream.title));
      assert.ok(context.includes(dream.summary));
      assert.ok(!context.includes(dream.details));
      assert.equal(await buildDreamContextText({ ...scope, gitBranch: "other" }), "");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

import { afterEach } from "vitest";
import { closeSharedDesktopServerClient } from "@spiritagent/sessions/host/remote-runtime";
import {
  configureServerConnector,
  resetServerConnectorForTests,
} from "@spiritagent/sessions/host/server-connector";
import type { DesktopDreamCollectorSnapshot } from "@spiritagent/api/types";
import type { DesktopConfigFile } from "@spiritagent/sessions/host/storage";

import {
  startDreamCollectorIfNeeded,
  type DreamCollectorServiceContext,
} from "./dream-collector-service.js";
import { emptyDreamCollectorSnapshot } from "./dreams.js";

afterEach(async () => {
  await closeSharedDesktopServerClient();
  resetServerConnectorForTests();
});

test("startDreamCollectorIfNeeded skips refreshRuntime when an idle tick makes no dream mutations", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dreams-idle-"));
  configureServerConnector(async () => ({
    client: {
      async call<Result = unknown>(method: string): Promise<Result> {
        if (method === "server.initialize") return {} as Result;
        if (method === "session.listStored") return [] as Result;
        return {} as Result;
      },
      onNotification() {
        return () => {};
      },
      onDisconnect() {
        return () => {};
      },
      close() {},
    },
  }));

  try {
    await runWithSpiritDataDir(dir, async () => {
      let running = false;
      let finishRun: (() => void) | undefined;
      const runFinished = new Promise<void>((resolve) => {
        finishRun = resolve;
      });
      let lastTick = 0;
      let status: DesktopDreamCollectorSnapshot = emptyDreamCollectorSnapshot("idle");
      let refreshRuntimeCalls = 0;
      let runSerializedCalls = 0;
      let pendingWork = Promise.resolve();

      const config = {
        dreams: { enabled: true, debugMode: false },
        secondaryLanguageModel: { providerId: "mock", name: "mock-model" },
        providers: [
          {
            id: "mock",
            extensionId: "mock",
            provider: "mock",
            enabled: true,
            config: {},
            credentials: {},
            manualModels: [{ name: "mock-model" }],
          },
        ],
        models: [
          {
            name: "mock-model",
            providerId: "mock",
            ref: { providerId: "mock", name: "mock-model" },
          },
        ],
      } as unknown as DesktopConfigFile;

      const ctx: DreamCollectorServiceContext = {
        state: () => ({
          workspaceRoot: dir,
          git: { isRepository: true, branch: "main" } as unknown as NonNullable<
            ReturnType<DreamCollectorServiceContext["state"]>
          >["git"],
          config,
          metadata: {} as unknown as NonNullable<
            ReturnType<DreamCollectorServiceContext["state"]>
          >["metadata"],
        }),
        initialized: () => true,
        runtimeBusy: () => false,
        running: () => running,
        setRunning: (next) => {
          running = next;
          if (!next) {
            finishRun?.();
          }
        },
        lastTickUnixMs: () => lastTick,
        setLastTickUnixMs: (value) => {
          lastTick = value;
        },
        status: () => status,
        setStatus: (next) => {
          status = next;
        },
        runSerialized: <T>(work: () => Promise<T>) => {
          runSerializedCalls += 1;
          const next = pendingWork.then(work);
          pendingWork = next.then(
            () => undefined,
            () => undefined,
          );
          return next;
        },
        activeBundle: () => ({}),
        refreshRuntime: async () => {
          refreshRuntimeCalls += 1;
        },
        clearLastRuntimeError: () => {},
      };

      startDreamCollectorIfNeeded(ctx);
      await runFinished;
      await pendingWork;

      assert.equal(status.state, "idle");
      assert.equal(refreshRuntimeCalls, 0);
      assert.equal(runSerializedCalls, 0);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildDreamContextText truncates long astral Unicode summaries without splitting surrogate pairs", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-dreams-unicode-"));
  try {
    const scope = { workspaceRoot: dir, gitBranch: "main" };
    const store = createHostDreamStore({ spiritDataDir: dir, scope });
    await store.record({
      title: "Emoji summary",
      summary: "🚀".repeat(7_000),
    });
    await runWithSpiritDataDir(dir, async () => {
      const context = await buildDreamContextText(scope);
      assert.ok(context.endsWith("...<truncated>"));
      const prefix = context.slice(0, -"...<truncated>".length);
      assert.equal(Array.from(prefix).length, 6_000);
      // No lone high surrogate at the truncation boundary.
      const lastCodeUnit = prefix.charCodeAt(prefix.length - 1);
      assert.ok(lastCodeUnit < 0xd800 || lastCodeUnit > 0xdbff);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
