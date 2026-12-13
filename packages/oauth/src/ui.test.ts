import assert from "node:assert/strict";
import { test } from "vitest";

import { deriveOAuthAuthorizationViewModel } from "./ui.js";

test("deriveOAuthAuthorizationViewModel maps all authorization phases and error overrides", () => {
  assert.deepEqual(deriveOAuthAuthorizationViewModel({ phase: "loading" }), {
    phase: "loading",
    canDisconnect: false,
  });

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel({
      phase: "waiting",
      authorizationUrl: "https://auth.example.test/authorize",
    }),
    {
      phase: "waiting",
      authorizationUrl: "https://auth.example.test/authorize",
      canDisconnect: false,
    },
  );

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel(
      {
        phase: "waiting",
        authorizationUrl: "https://auth.example.test/authorize",
      },
      "Failed to launch browser.",
    ),
    {
      phase: "waiting",
      authorizationUrl: "https://auth.example.test/authorize",
      errorMessage: "Failed to launch browser.",
      canDisconnect: false,
    },
  );

  assert.deepEqual(deriveOAuthAuthorizationViewModel({ phase: "connected" }), {
    phase: "connected",
    canDisconnect: true,
  });

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel({ phase: "connected", accountLabel: "demo-user" }),
    {
      phase: "connected",
      accountLabel: "demo-user",
      canDisconnect: true,
    },
  );

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel(
      { phase: "error", message: "Authorization denied." },
      "Ignored secondary error.",
    ),
    {
      phase: "error",
      errorMessage: "Authorization denied.",
      canDisconnect: false,
    },
  );

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel({
      phase: "error",
      message: "Stored credentials invalid.",
      canDisconnect: true,
    }),
    {
      phase: "error",
      errorMessage: "Stored credentials invalid.",
      canDisconnect: true,
    },
  );
});
