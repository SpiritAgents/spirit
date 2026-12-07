/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ExtensionTabHost } from "@/components/extension-tab-host";
import { ExtensionViewHost } from "@/components/extension-view-host";
import { ProviderConnectDialog } from "@/components/settings/models/provider-connect-dialog";
import { closeAllOpenExtensionViews, openExtensionView } from "@/lib/extension-view-runtime";
import { EXTENSION_PAGE_CONTEXT } from "@/lib/extension-page-frame";
import { SPIRIT_EXTENSION_TAB_CONTEXT } from "@/lib/extension-tab-frame";
import i18n, {
  changeLanguage,
  registerLocaleSwitchParticipant,
  setStoredLanguage,
} from "@/lib/i18n";
import type { DesktopExtensionListItem, ProviderContributionSummaryDto } from "@/types";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeProviderContribution(locale: "en-US" | "zh-Hans-CN"): ProviderContributionSummaryDto {
  const zh = locale === "zh-Hans-CN";
  return {
    extensionId: "personal/locale-demo",
    providerId: "demo-provider",
    displayName: zh ? "演示架构提供商" : "Demo Schema Provider",
    defaultDisplayName: "Demo Schema Provider",
    iconMonochrome: true,
    featured: true,
    capabilities: ["chat"],
    models: { catalog: false, manual: true },
    credentialSlots: [{ key: "apiKey", required: true }],
    connectForm: {
      fields: [
        {
          key: "apiKey",
          kind: "secret",
          target: "credential",
          label: zh ? "演示 API 密钥" : "Demo API Key",
          description: zh ? "请输入演示密钥。" : "Enter your demo API key.",
          placeholder: zh ? "sk-demo-中文占位符" : "sk-demo-english",
          required: true,
        },
        {
          key: "baseUrl",
          kind: "url",
          target: "config",
          label: zh ? "接口地址" : "Endpoint URL",
          placeholder: zh ? "https://示例地址" : "https://example.test",
          required: false,
        },
        {
          key: "note",
          kind: "text",
          target: "config",
          label: zh ? "备注" : "Note",
          placeholder: zh ? "可选备注" : "Optional note",
          required: false,
        },
      ],
    },
    catalogTtlMs: 60_000,
  };
}

beforeEach(async () => {
  localStorage.clear();
  setStoredLanguage("zh-Hans-CN");
  await i18n.changeLanguage("zh-Hans-CN");
});

afterEach(() => {
  cleanup();
});

test("changeLanguage waits for host preparation and commits app + extension state in a single React render", async () => {
  const gate = deferred<void>();
  const renderedPairs: Array<{ appTitle: string; extName: string }> = [];

  function Surface() {
    const { t } = useTranslation();
    const [extName, setExtName] = useState("本地化同帧演示");

    useEffect(() => {
      return registerLocaleSwitchParticipant({
        async prepare(locale) {
          await gate.promise;
          return {
            commit() {
              setExtName(locale === "en-US" ? "Locale Sync Demo" : "本地化同帧演示");
            },
          };
        },
      });
    }, []);

    const appTitle = t("marketplace.title");
    renderedPairs.push({ appTitle, extName });
    return (
      <div>
        <h1>{appTitle}</h1>
        <span data-testid="ext-name">{extName}</span>
      </div>
    );
  }

  render(
    <I18nextProvider i18n={i18n}>
      <Surface />
    </I18nextProvider>,
  );

  expect(renderedPairs).toEqual([{ appTitle: "扩展", extName: "本地化同帧演示" }]);

  const switchPromise = changeLanguage("en-US");
  // While prepare is still pending, neither app copy nor extension name may flip.
  await Promise.resolve();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("扩展");
  expect(screen.getByTestId("ext-name").textContent).toBe("本地化同帧演示");
  expect(renderedPairs).toEqual([{ appTitle: "扩展", extName: "本地化同帧演示" }]);

  await act(async () => {
    gate.resolve();
    const committed = await switchPromise;
    expect(committed).toBe(true);
  });

  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Extensions");
  expect(screen.getByTestId("ext-name").textContent).toBe("Locale Sync Demo");
  expect(document.documentElement.lang).toBe("en-US");

  // Every render must be strictly synchronized: zero intermediate torn renders.
  for (const pair of renderedPairs) {
    const appIsEn = pair.appTitle === "Extensions";
    const extIsEn = pair.extName === "Locale Sync Demo";
    expect(appIsEn).toBe(extIsEn);
  }
});

test("rapid consecutive locale switches cancel stale prepares and commit only the latest locale", async () => {
  const firstGate = deferred<void>();
  const secondGate = deferred<void>();
  const cancelledLocales: string[] = [];
  const committedLocales: string[] = [];

  const unregister = registerLocaleSwitchParticipant({
    async prepare(locale) {
      if (locale === "en-US") {
        await firstGate.promise;
      } else if (locale === "ja") {
        await secondGate.promise;
      }
      return {
        commit() {
          committedLocales.push(locale);
        },
        cancel() {
          cancelledLocales.push(locale);
        },
      };
    },
  });

  try {
    const firstSwitch = changeLanguage("en-US");
    const secondSwitch = changeLanguage("ja");

    secondGate.resolve();
    expect(await secondSwitch).toBe(true);
    expect(i18n.language).toBe("ja");
    expect(committedLocales).toEqual(["ja"]);

    firstGate.resolve();
    expect(await firstSwitch).toBe(false);
    expect(i18n.language).toBe("ja");
    expect(cancelledLocales).toEqual(["en-US"]);
    expect(committedLocales).toEqual(["ja"]);
  } finally {
    unregister();
  }
});

test("ProviderConnectDialog updates schema labels, placeholders, and active validation errors in the same frame while preserving typed input", async () => {
  const noop = vi.fn(async () => ({}) as never);
  const renders: Array<{ appConnectText: string; fieldLabel: string; errorText: string }> = [];

  function DialogHarness() {
    const { t } = useTranslation();
    const [contribution, setContribution] = useState<ProviderContributionSummaryDto>(() =>
      makeProviderContribution("zh-Hans-CN"),
    );

    useEffect(() => {
      return registerLocaleSwitchParticipant({
        async prepare(locale) {
          return {
            commit() {
              setContribution(
                makeProviderContribution(locale === "en-US" ? "en-US" : "zh-Hans-CN"),
              );
            },
          };
        },
      });
    }, []);

    renders.push({
      appConnectText: t("settings.connectProvider"),
      fieldLabel: String(contribution.connectForm.fields[0]?.label ?? ""),
      errorText: document.querySelector("[role='alert']")?.textContent ?? "",
    });

    return (
      <ProviderConnectDialog
        contribution={contribution}
        open={true}
        onOpenChange={() => undefined}
        onProviderConnect={noop}
        onProviderModelsRefresh={noop}
        onProviderModelsAdd={noop}
        onProviderAuthBegin={noop}
        onProviderAuthPoll={noop}
        onProviderAuthCancel={noop}
      />
    );
  }

  render(
    <I18nextProvider i18n={i18n}>
      <DialogHarness />
    </I18nextProvider>,
  );

  // Fill fields to verify user-typed drafts survive a live locale switch without remounting.
  fireEvent.change(screen.getByPlaceholderText("sk-demo-中文占位符"), {
    target: { value: "secret-token" },
  });
  const noteInput = screen.getByPlaceholderText("可选备注") as HTMLTextAreaElement;
  fireEvent.change(noteInput, { target: { value: "keep-me-across-switch" } });

  expect(screen.getByRole("heading", { name: "连接演示架构提供商" })).toBeTruthy();
  expect(screen.getByText("演示 API 密钥")).toBeTruthy();
  expect(screen.getByText("接口地址")).toBeTruthy();
  expect(screen.getByPlaceholderText("sk-demo-中文占位符")).toBeTruthy();
  expect(screen.getByPlaceholderText("https://示例地址")).toBeTruthy();

  await act(async () => {
    const committed = await changeLanguage("en-US");
    expect(committed).toBe(true);
  });

  // Title, field labels, placeholders, and buttons all flipped to English together.
  expect(screen.getByRole("heading", { name: "Connect Demo Schema Provider" })).toBeTruthy();
  expect(screen.getByText("Demo API Key")).toBeTruthy();
  expect(screen.getByText("Endpoint URL")).toBeTruthy();
  expect(screen.getByPlaceholderText("sk-demo-english")).toBeTruthy();
  expect(screen.getByPlaceholderText("https://example.test")).toBeTruthy();
  // User-typed draft values are preserved without remounting the dialog.
  expect((screen.getByPlaceholderText("sk-demo-english") as HTMLInputElement).value).toBe(
    "secret-token",
  );
  expect((screen.getByPlaceholderText("Optional note") as HTMLTextAreaElement).value).toBe(
    "keep-me-across-switch",
  );

  // Zero torn renders between app copy and schema-driven contribution labels.
  for (const snapshot of renders) {
    expect(snapshot.appConnectText === "Connect Provider").toBe(
      snapshot.fieldLabel === "Demo API Key",
    );
  }
});

test("ProviderConnectDialog relocalizes active validation errors in the same frame", async () => {
  const noop = vi.fn(async () => ({}) as never);

  render(
    <I18nextProvider i18n={i18n}>
      <ProviderConnectDialog
        contribution={makeProviderContribution("zh-Hans-CN")}
        existingInstanceId="inst-1"
        initialPhase="models"
        open={true}
        onOpenChange={() => undefined}
        onProviderConnect={noop}
        onProviderModelsRefresh={noop}
        onProviderModelsAdd={noop}
        onProviderAuthBegin={noop}
        onProviderAuthPoll={noop}
        onProviderAuthCancel={noop}
      />
    </I18nextProvider>,
  );

  // Trigger manual model validation error in zh-Hans-CN.
  fireEvent.click(screen.getByRole("button", { name: i18n.t("common.save") }));
  expect(screen.getByRole("alert").textContent).toBe(i18n.t("settings.modelNameRequired"));

  await act(async () => {
    await changeLanguage("en-US");
  });

  // Validation error immediately reflects the new English locale.
  expect(screen.getByRole("alert").textContent).toBe(i18n.t("settings.modelNameRequired"));
  expect(screen.getByRole("alert").textContent).toMatch(/model/i);
});

test("ExtensionTabHost pushes the new locale to its iframe at commit without duplicate post-effect sends", async () => {
  const posted: Array<{ type: string; locale: string; hostLanguageAtPost: string }> = [];
  const fakeWindow = {
    postMessage: (data: { type?: string; locale?: string }) => {
      if (data?.type === SPIRIT_EXTENSION_TAB_CONTEXT) {
        posted.push({
          type: data.type,
          locale: String(data.locale ?? ""),
          hostLanguageAtPost: i18n.language,
        });
      }
    },
  };

  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <ExtensionTabHost
        tab={{
          id: "ext-tab-1",
          kind: "extension",
          extensionId: "personal/locale-demo",
          contributionId: "demo-tab",
          instanceId: "inst-1",
          channelId: "chan-1",
          scope: { kind: "window-shared" },
          navigationRevision: 0,
        }}
        contribution={{
          id: "demo-tab",
          name: "演示内嵌标签页",
          path: "ui/demo-tab.html",
          icon: { type: "file", path: "icon.svg", monochrome: true },
          defaultScope: "window-shared",
        }}
        active={true}
      />
    </I18nextProvider>,
  );

  const iframe = container.querySelector("iframe");
  expect(iframe).toBeTruthy();
  Object.defineProperty(iframe, "contentWindow", { value: fakeWindow, configurable: true });
  posted.length = 0;

  await act(async () => {
    const committed = await changeLanguage("en-US");
    expect(committed).toBe(true);
  });

  // Exactly one context message with the new locale, sent right before host i18n flips in the same frame slice.
  expect(posted).toEqual([
    {
      type: SPIRIT_EXTENSION_TAB_CONTEXT,
      locale: "en-US",
      hostLanguageAtPost: "zh-Hans-CN",
    },
  ]);
});

test("ExtensionViewHost updates its dialog title and pushes iframe locale on the same commit", async () => {
  const posted: Array<{ type: string; locale: string }> = [];
  const fakeWindow = {
    postMessage: (data: { type?: string; locale?: string }) => {
      if (data?.type === EXTENSION_PAGE_CONTEXT) {
        posted.push({ type: data.type, locale: String(data.locale ?? "") });
      }
    },
  };

  const makeExtensionsList = (locale: "en-US" | "zh-Hans-CN"): DesktopExtensionListItem[] => [
    {
      id: "personal/locale-demo",
      displayName: locale === "zh-Hans-CN" ? "本地化同帧演示" : "Locale Sync Demo",
      version: "1.0.0",
      enabled: true,
      supportedHosts: ["desktop"],
      installed: true,
      desktopViews: [
        {
          id: "authorize",
          path: "ui/authorize.html",
          title: locale === "zh-Hans-CN" ? "授权演示扩展" : "Authorize Demo Extension",
        },
      ],
    },
  ];

  function ViewHarness() {
    const [extensionsList, setExtensionsList] = useState(() => makeExtensionsList("zh-Hans-CN"));
    useEffect(() => {
      return registerLocaleSwitchParticipant({
        async prepare(locale) {
          return {
            commit() {
              setExtensionsList(makeExtensionsList(locale === "en-US" ? "en-US" : "zh-Hans-CN"));
            },
          };
        },
      });
    }, []);
    return <ExtensionViewHost extensionsList={extensionsList} />;
  }

  render(
    <I18nextProvider i18n={i18n}>
      <ViewHarness />
    </I18nextProvider>,
  );

  try {
    await act(async () => {
      void openExtensionView({
        extensionId: "personal/locale-demo",
        viewId: "authorize",
        title: "授权演示扩展",
      });
    });

    expect(screen.getByRole("heading", { name: "授权演示扩展" })).toBeTruthy();
    const iframe = document.querySelector("iframe");
    expect(iframe).toBeTruthy();
    Object.defineProperty(iframe, "contentWindow", { value: fakeWindow, configurable: true });
    posted.length = 0;

    await act(async () => {
      const committed = await changeLanguage("en-US");
      expect(committed).toBe(true);
    });

    expect(screen.getByRole("heading", { name: "Authorize Demo Extension" })).toBeTruthy();
    expect(posted).toEqual([{ type: EXTENSION_PAGE_CONTEXT, locale: "en-US" }]);
  } finally {
    act(() => {
      closeAllOpenExtensionViews();
    });
  }
});

test("ExtensionTabHost delivers concurrent non-locale context changes that land in the same locale commit", async () => {
  const posted: Array<{ locale: string; workspaceRoot?: string }> = [];
  const fakeWindow = {
    postMessage: (data: { type?: string; locale?: string; workspaceRoot?: string }) => {
      if (data?.type === SPIRIT_EXTENSION_TAB_CONTEXT) {
        posted.push({
          locale: String(data.locale ?? ""),
          workspaceRoot: data.workspaceRoot,
        });
      }
    },
  };

  function Harness() {
    const [workspaceRoot, setWorkspaceRoot] = useState("/repo/before");
    useEffect(() => {
      return registerLocaleSwitchParticipant({
        async prepare() {
          return {
            commit() {
              setWorkspaceRoot("/repo/after");
            },
          };
        },
      });
    }, []);
    return (
      <ExtensionTabHost
        tab={{
          id: "ext-tab-concurrent",
          kind: "extension",
          extensionId: "personal/locale-demo",
          contributionId: "demo-tab",
          instanceId: "inst-1",
          channelId: "chan-2",
          scope: { kind: "window-shared" },
          navigationRevision: 0,
        }}
        contribution={{
          id: "demo-tab",
          name: "演示内嵌标签页",
          path: "ui/demo-tab.html",
          icon: { type: "file", path: "icon.svg", monochrome: true },
          defaultScope: "window-shared",
        }}
        workspaceRoot={workspaceRoot}
        active={true}
      />
    );
  }

  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <Harness />
    </I18nextProvider>,
  );

  const iframe = container.querySelector("iframe");
  expect(iframe).toBeTruthy();
  Object.defineProperty(iframe, "contentWindow", { value: fakeWindow, configurable: true });
  posted.length = 0;

  await act(async () => {
    const committed = await changeLanguage("en-US");
    expect(committed).toBe(true);
  });

  // Initial frame-sync delivers the new locale immediately, followed by the updated workspaceRoot
  // from the same React commit rather than dropping it as a duplicate locale send.
  expect(posted).toEqual([
    { locale: "en-US", workspaceRoot: "/repo/before" },
    { locale: "en-US", workspaceRoot: "/repo/after" },
  ]);
});
