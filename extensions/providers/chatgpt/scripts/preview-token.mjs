import { fileURLToPath } from "node:url";
import { resolveSpiritDataDir } from "../../../../packages/config/dist/data-paths.js";
import { loadSpiritConfig } from "../../../../packages/config/dist/schema.js";
import { updateProviderCredentialSlotLocked } from "../../../../packages/config/dist/provider-credentials.js";
import { createChatGptCredentialManager } from "../src/oauth.ts";

export async function issueAccessToken({ instanceId, rejectedToken }, { dataDir, fetch, store }) {
  const entry = loadSpiritConfig(dataDir)?.providers.find((provider) => provider.id === instanceId);
  if (
    entry?.extensionId !== "built-in/chatgpt" ||
    entry.provider !== "chatgpt" ||
    entry.enabled === false ||
    entry.credentials?.oauth ||
    (rejectedToken !== undefined && typeof rejectedToken !== "string")
  ) {
    throw new Error("No matching managed ChatGPT login");
  }
  // Read under the same lock as the daily provider. Another process may be
  // midway through replacing a sharded login when this helper starts.
  let accessToken;
  await updateProviderCredentialSlotLocked(
    dataDir,
    instanceId,
    "oauth",
    async (current) => {
      let next = current;
      const manager = createChatGptCredentialManager({
        instanceId,
        fetch,
        credentials: {
          get: async () => next,
          update: async (_, updater) => {
            // A preview can rotate a login but cannot clear it on a terminal error.
            next = (await updater(next)) ?? next;
            return next;
          },
        },
      });
      accessToken =
        rejectedToken === undefined
          ? await manager.getAccessToken()
          : await manager.refreshAfterUnauthorized(rejectedToken);
      return next;
    },
    { store },
  );
  return accessToken;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.send) {
  process.once("message", async (request) => {
    try {
      const accessToken = await issueAccessToken(request, {
        dataDir: resolveSpiritDataDir(),
        fetch: globalThis.fetch,
      });
      process.send({ accessToken });
    } catch {
      process.send({ failed: true });
    } finally {
      process.disconnect();
    }
  });
}
