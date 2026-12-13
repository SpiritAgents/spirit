// @vitest-environment jsdom
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import i18next from "i18next";
import { createPageI18n } from "@spiritagent/extension-sdk";
import type { OAuthAuthorizationState } from "@spiritagent/oauth/ui";

import { resources } from "../../locales.js";
import { VercelAuthorizationView } from "./vercel-authorization-view.js";

afterEach(cleanup);

async function renderView(
  state: OAuthAuthorizationState,
  overrides: {
    close?: (result?: unknown) => void;
    openExternal?: (url: string) => Promise<void>;
  } = {},
) {
  const close = overrides.close ?? vi.fn();
  const openExternal = overrides.openExternal ?? vi.fn(async () => {});
  const i18n = await createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: "en-US",
  });
  render(
    <I18nextProvider i18n={i18n}>
      <VercelAuthorizationView state={state} close={close} openExternal={openExternal} />
    </I18nextProvider>,
  );
  return { close, openExternal };
}

test("waiting state renders prompt, launches external authorization URL, and surfaces launch errors", async () => {
  const openExternal = vi
    .fn<(url: string) => Promise<void>>()
    .mockResolvedValueOnce()
    .mockRejectedValueOnce(new Error("Browser failed"));
  const close = vi.fn();
  await renderView(
    { phase: "waiting", authorizationUrl: "https://vercel.com/oauth/authorize?state=abc" },
    { close, openExternal },
  );

  assert.ok(screen.getByText("Waiting for browser authorization"));
  assert.equal(screen.queryByRole("button", { name: "Disconnect" }), null);

  const openButton = screen.getByRole("button", { name: "Open Vercel Authorization Page" });
  fireEvent.click(openButton);
  await waitFor(() => {
    assert.equal(openExternal.mock.calls.length, 1);
  });
  assert.equal(openExternal.mock.calls[0]?.[0], "https://vercel.com/oauth/authorize?state=abc");

  fireEvent.click(openButton);
  await waitFor(() => {
    assert.match(screen.getByRole("alert").textContent ?? "", /Browser failed/);
  });

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  assert.deepEqual(close.mock.calls[0], [{ dismissed: true }]);
});

test("connected state renders accountLabel when present and falls back cleanly when omitted", async () => {
  const closeWithLabel = vi.fn();
  await renderView(
    { phase: "connected", accountLabel: "fixture-account" },
    { close: closeWithLabel },
  );
  assert.ok(screen.getByText("Connected as @fixture-account"));
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  assert.deepEqual(closeWithLabel.mock.calls[0], [{ disconnect: true }]);

  cleanup();
  const closeWithoutLabel = vi.fn();
  await renderView({ phase: "connected" }, { close: closeWithoutLabel });
  assert.ok(screen.getByText("Connected to Vercel"));
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  assert.deepEqual(closeWithoutLabel.mock.calls[0], [{ disconnect: true }]);
});

test("error states control disconnect visibility and close results", async () => {
  await renderView({ phase: "error", message: "Vercel authorization was denied." });
  assert.equal(screen.getByRole("alert").textContent, "Vercel authorization was denied.");
  assert.equal(screen.queryByRole("button", { name: "Disconnect" }), null);

  cleanup();
  const closeCorrupt = vi.fn();
  await renderView(
    { phase: "error", message: "Stored Vercel authorization is invalid.", canDisconnect: true },
    { close: closeCorrupt },
  );
  assert.equal(screen.getByRole("alert").textContent, "Stored Vercel authorization is invalid.");
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  assert.deepEqual(closeCorrupt.mock.calls[0], [{ disconnect: true }]);
});
