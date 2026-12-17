import assert from "node:assert/strict";
import { test } from "vitest";

import { deriveOAuthAuthorizationViewModel } from "./ui.js";

test("a launch error keeps the authorization URL available but cannot mask an OAuth error", () => {
  const waiting = {
    phase: "waiting",
    authorizationUrl: "https://auth.example.test/authorize",
  } as const;
  const launchError = "Failed to launch browser.";
  const view = deriveOAuthAuthorizationViewModel(waiting, launchError);
  assert.equal(view.errorMessage, launchError);
  assert.equal(view.authorizationUrl, waiting.authorizationUrl);
  assert.equal(view.canDisconnect, false);

  const error = { phase: "error", message: "Authorization denied." } as const;
  const denied = deriveOAuthAuthorizationViewModel(error, launchError);
  assert.equal(denied.errorMessage, error.message);
  assert.equal(denied.canDisconnect, false);
  assert.equal(
    deriveOAuthAuthorizationViewModel({ ...error, canDisconnect: true }).canDisconnect,
    true,
  );
  assert.equal(deriveOAuthAuthorizationViewModel({ phase: "connected" }).canDisconnect, true);
});
