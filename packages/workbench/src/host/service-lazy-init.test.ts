import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { createHostExtensionManagerSpy, createDesktopExtensionStateStoreSpy } = vi.hoisted(() => ({
  createHostExtensionManagerSpy: vi.fn(),
  createDesktopExtensionStateStoreSpy: vi.fn(),
}));

vi.mock("@spiritagent/extensions", async (importOriginal) => {
  const original = await importOriginal<typeof import("@spiritagent/extensions")>();
  return {
    ...original,
    createHostExtensionManager: (
      ...args: Parameters<typeof original.createHostExtensionManager>
    ) => {
      createHostExtensionManagerSpy(...args);
      return original.createHostExtensionManager(...args);
    },
  };
});

vi.mock("@spiritagent/sessions/host/storage", async (importOriginal) => {
  const original = await importOriginal<typeof import("@spiritagent/sessions/host/storage")>();
  return {
    ...original,
    createDesktopExtensionStateStore: (
      ...args: Parameters<typeof original.createDesktopExtensionStateStore>
    ) => {
      createDesktopExtensionStateStoreSpy(...args);
      return original.createDesktopExtensionStateStore(...args);
    },
  };
});

describe("workbench host service lazy construction", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    createHostExtensionManagerSpy.mockClear();
    createDesktopExtensionStateStoreSpy.mockClear();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    vi.resetModules();
  });

  it("defers DesktopHostService construction until first use so setSpiritDataDirOverride takes effect", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "spirit-lazy-service-"));
    tempDirs.push(tempDir);

    vi.resetModules();
    const storage = await import("@spiritagent/sessions/host/storage");
    const serviceModule = await import("./service.js");

    // Importing the module and calling shutdown before first use must not construct DesktopHostService.
    expect(createDesktopExtensionStateStoreSpy).not.toHaveBeenCalled();
    expect(createHostExtensionManagerSpy).not.toHaveBeenCalled();
    await expect(serviceModule.shutdownDesktopHostService()).resolves.toBeUndefined();
    expect(createDesktopExtensionStateStoreSpy).not.toHaveBeenCalled();
    expect(createHostExtensionManagerSpy).not.toHaveBeenCalled();

    // Setting the override after module import must govern the first lazy construction.
    storage.setSpiritDataDirOverride(tempDir);
    const unsubscribe = serviceModule.subscribeDesktopSessionListUpdates(() => {});
    try {
      expect(createDesktopExtensionStateStoreSpy).toHaveBeenCalledTimes(1);
      expect(createDesktopExtensionStateStoreSpy.mock.calls[0]?.[0]).toMatchObject({
        spiritDataDir: tempDir,
      });
      expect(createHostExtensionManagerSpy).toHaveBeenCalledTimes(1);
      expect(createHostExtensionManagerSpy.mock.calls[0]?.[0]).toMatchObject({
        spiritDataDir: tempDir,
      });
    } finally {
      unsubscribe();
      await serviceModule.shutdownDesktopHostService();
    }
  });
});
