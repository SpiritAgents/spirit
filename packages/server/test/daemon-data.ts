import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sessionsDatabasePath } from "@spiritagent/config/data-paths";
import {
  BUILT_IN_MARKETPLACE_SOURCE_ID,
  BUILT_IN_STATE_FILE_NAME,
  readBuiltInMarketplaceIndex,
  type BuiltInState,
} from "@spiritagent/extensions";

export { closeSessionStore } from "@spiritagent/sessions/store/session-store";

export function readUsage(dataDir: string) {
  const db = new DatabaseSync(sessionsDatabasePath(dataDir), { readOnly: true });
  try {
    return db.prepare("SELECT * FROM session_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

const config = {
  schemaVersion: 1,
  providers: [
    {
      id: "fixture",
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
      credentials: { apiKey: { value: "fixture-key" } },
      manualModels: [{ name: "fixture-model" }, { name: "next-model" }],
    },
  ],
  activeModel: { providerId: "fixture", name: "fixture-model" },
};

export async function createDaemonData(
  providerConfig: Record<string, unknown> | null = config,
  { fullCatalog = false, withSpirit = false } = {},
) {
  // Keep Unix socket paths short even when the system temp directory is deep.
  const root = await mkdtemp(path.join(tmpdir(), "ss-"));
  const dataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w");
  await Promise.all([mkdir(dataDir), mkdir(workspaceRoot)]);

  if (providerConfig !== null) {
    await writeFile(path.join(dataDir, "config.json"), JSON.stringify(providerConfig));
  }
  if (!fullCatalog) {
    // Exercise the real provider without installing the rest of the catalog per session.
    const index = await readBuiltInMarketplaceIndex();
    const state: BuiltInState = {
      removedSkillNames: [],
      removedExtensionIds: index.extensions
        .filter(({ name }) => name !== "custom" && !(withSpirit && name === "spirit"))
        .map(({ name }) => `${BUILT_IN_MARKETPLACE_SOURCE_ID}/${name}`),
    };
    await writeFile(path.join(dataDir, BUILT_IN_STATE_FILE_NAME), JSON.stringify(state));
  }
  return { root, dataDir, workspaceRoot };
}
