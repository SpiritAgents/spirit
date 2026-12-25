import { fork } from "node:child_process";
import path from "node:path";
import {
  invalidateKeyringPasswordCache,
  isInheritedKeyringSlot,
} from "../../../../packages/config/dist/keyring-secret.js";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
} from "../../../../packages/config/dist/provider-credentials.js";

// The child runs the primary checkout's code under the same signed Electron.
// Neither credentials nor rejected bearer tokens belong in argv, env or logs.
export function requestAccessToken(primary, dataDir, instanceId, rejectedToken) {
  const script = path.join(primary, "extensions/providers/chatgpt/scripts/preview-token.mjs");
  return new Promise((resolve, reject) => {
    const child = fork(script, [], {
      cwd: primary,
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        ELECTRON_RUN_AS_NODE: "1",
        SPIRIT_DATA_DIR: dataDir,
      },
    });
    const fail = () =>
      reject(
        new Error(
          "Could not obtain a ChatGPT access token from the primary checkout. Check the primary build and sign-in.",
        ),
      );
    child.once("error", fail);
    child.once("exit", fail);
    child.once("message", (message) => {
      if (typeof message?.accessToken === "string" && message.accessToken)
        resolve(message.accessToken);
      else fail();
    });
    child.send({ instanceId, rejectedToken }, (error) => {
      if (error) fail();
    });
  });
}

export function previewTokenDelegate(entry, slot) {
  if (
    slot !== "oauth" ||
    entry.credentials?.[slot] ||
    (entry.extensionId && entry.extensionId !== "built-in/chatgpt") ||
    (entry.provider && entry.provider !== "chatgpt")
  )
    return;
  const account = providerUnifiedSlotAccount(entry.id, slot);
  if (!isInheritedKeyringSlot(PROVIDER_KEYRING_SERVICE, account)) return;
  const primary = process.env.SPIRIT_PREVIEW_PRIMARY;
  const dataDir = process.env.SPIRIT_PREVIEW_SOURCE;
  return async (rejectedToken) => {
    const token = await requestAccessToken(primary, dataDir, entry.id, rejectedToken);
    // Catalog writes immediately fingerprint the current credential after list().
    invalidateKeyringPasswordCache(PROVIDER_KEYRING_SERVICE, account);
    return token;
  };
}
