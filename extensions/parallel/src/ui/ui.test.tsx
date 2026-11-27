/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import type { ReactNode } from "react";
import { resources } from "../locales.js";
import { ParallelAuthorizationView } from "./components/parallel-authorization-view.js";

const i18n = i18next.createInstance();
await i18n.init({
  resources,
  lng: "en-US",
  fallbackLng: "en-US",
  interpolation: { escapeValue: false },
});
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrap = (children: ReactNode) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;

test("waiting lets the user reopen the authorization page or cancel", () => {
  const close = vi.fn();
  const openExternal = vi.fn(async () => {});
  render(
    wrap(
      <ParallelAuthorizationView
        state={{
          phase: "waiting",
          authorizationUrl: "https://platform.parallel.ai/getServiceKeys/authorize?x=1",
        }}
        close={close}
        openExternal={openExternal}
      />,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Parallel Authorization Page" }));
  expect(openExternal).toHaveBeenCalledWith(
    "https://platform.parallel.ai/getServiceKeys/authorize?x=1",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(close).toHaveBeenCalledWith({ dismissed: true });
});

test("a connected state shows the localized status and disconnect action", () => {
  const close = vi.fn();
  render(
    wrap(
      <ParallelAuthorizationView
        state={{ phase: "connected" }}
        close={close}
        openExternal={async () => {}}
      />,
    ),
  );
  expect(screen.getByText("Connected to Parallel")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(close).toHaveBeenCalledWith({ disconnect: true });
});

test("errors are announced and only recoverable credential errors offer disconnect", () => {
  const { rerender } = render(
    wrap(
      <ParallelAuthorizationView
        state={{ phase: "error", message: "Parallel authorization was denied." }}
        close={() => {}}
        openExternal={async () => {}}
      />,
    ),
  );
  expect(screen.getByRole("alert").textContent).toBe("Parallel authorization was denied.");
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  rerender(
    wrap(
      <ParallelAuthorizationView
        state={{ phase: "error", message: "Stored authorization is invalid.", canDisconnect: true }}
        close={() => {}}
        openExternal={async () => {}}
      />,
    ),
  );
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
});

test("the view follows the page locale", async () => {
  await act(() => i18n.changeLanguage("zh-Hans-CN"));
  render(
    wrap(
      <ParallelAuthorizationView
        state={{
          phase: "waiting",
          authorizationUrl: "https://platform.parallel.ai/getServiceKeys/authorize",
        }}
        close={() => {}}
        openExternal={async () => {}}
      />,
    ),
  );
  expect(screen.getByText("等待浏览器授权")).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开 Parallel 授权页面" })).toBeTruthy();
  await act(() => i18n.changeLanguage("en-US"));
});
