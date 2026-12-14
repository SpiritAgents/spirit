/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import i18n from "@/lib/i18n";

const { openExtensionViewMock } = vi.hoisted(() => ({
  openExtensionViewMock: vi.fn(),
}));

vi.mock("@/lib/extension-view-runtime", () => ({
  openExtensionView: openExtensionViewMock,
}));

import {
  ProviderConnectDialog,
  type ProviderConnectDialogProps,
} from "@/components/settings/models/provider-connect-dialog";
import type { ProviderContributionSummaryDto } from "@spiritagent/api/types";

beforeEach(() => {
  openExtensionViewMock.mockReset();
});

afterEach(async () => {
  cleanup();
  if (i18n.language !== "en-US") {
    await i18n.changeLanguage("en-US");
  }
});

function makeContribution(
  overrides: Partial<ProviderContributionSummaryDto> = {},
): ProviderContributionSummaryDto {
  return {
    extensionId: "builtin/test-provider",
    providerId: "test-provider",
    displayName: "Test Provider",
    defaultDisplayName: "Test Provider",
    iconMonochrome: false,
    featured: false,
    capabilities: [],
    credentialSlots: [],
    catalogTtlMs: 0,
    connectForm: {
      fields: [
        {
          key: "apiKey",
          kind: "secret",
          target: "credential",
          label: "API Key",
          placeholder: "sk-...",
          required: true,
          envHint: "TEST_PROVIDER_API_KEY",
        },
      ],
    },
    models: {
      catalog: true,
      manual: false,
    },
    ...overrides,
  };
}

function renderDialog(
  contribution: ProviderContributionSummaryDto,
  overrides: Partial<ProviderConnectDialogProps> = {},
) {
  const props: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect: vi.fn().mockResolvedValue({
      instance: { id: "test-provider" },
    }),
    onProviderModelsRefresh: vi.fn().mockResolvedValue({
      models: [
        { name: "model-alpha", displayName: "Model Alpha" },
        { name: "model-beta", displayName: "Model Beta" },
      ],
      refreshedAtUnixMs: 1000,
    }),
    onProviderManualModelsAdd: vi.fn().mockResolvedValue({
      added: ["model-alpha"],
    }),
    onProviderAuthBegin: vi.fn(),
    onProviderAuthPoll: vi.fn(),
    onProviderAuthCancel: vi.fn().mockResolvedValue({ ok: true }),
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
    ...overrides,
  };
  render(<ProviderConnectDialog {...props} />);
  return props;
}

test("renders minimalist connect form for all 7 declarative field kinds and visibleWhen rules", async () => {
  const contribution = makeContribution({
    displayName: "Universal Gateway",
    connectForm: {
      fields: [
        {
          key: "authMode",
          kind: "select",
          target: "config",
          label: "Auth Mode",
          default: "token",
          options: [
            { value: "token", label: "Token", description: "Authenticate with a static token." },
            { value: "custom", label: "Custom" },
            { value: "iam", label: "IAM" },
          ],
        },
        {
          key: "project",
          kind: "string",
          target: "config",
          label: "Project Name",
          description: "Identifier for your workspace project.",
          placeholder: "my-project",
          required: true,
        },
        {
          key: "token",
          kind: "secret",
          target: "credential",
          label: "Access Token",
          envHint: "GATEWAY_TOKEN",
          helpUrl: "https://docs.example/tokens",
          required: true,
          visibleWhen: { field: "authMode", equals: "token" },
        },
        {
          key: "endpoint",
          kind: "url",
          target: "config",
          label: "Endpoint URL",
          default: "https://gateway.example/v1",
          required: true,
          visibleWhen: { field: "authMode", in: ["token", "custom"] },
        },
        {
          key: "timeoutSec",
          kind: "number",
          target: "config",
          label: "Timeout Seconds",
          default: 30,
        },
        {
          key: "strictTls",
          kind: "boolean",
          target: "config",
          label: "Strict TLS",
          default: true,
        },
        {
          key: "pemBundle",
          kind: "text",
          target: "credential",
          label: "PEM Bundle",
          visibleWhen: { field: "authMode", equals: "iam" },
        },
      ],
    },
  });

  const props = renderDialog(contribution);

  expect(screen.getByRole("dialog", { name: "Connect Universal Gateway" })).toBeTruthy();
  // Minimalist dialog omits field and option descriptions
  expect(screen.queryByText("Identifier for your workspace project.")).toBeNull();
  expect(screen.queryByText("Authenticate with a static token.")).toBeNull();

  // Visible under default authMode="token": project, token, endpoint, timeoutSec, strictTls
  const projectName = screen.getByLabelText("Project Name");
  const authMode = screen.getByRole("combobox", { name: "Auth Mode" });
  expect(projectName.parentElement!.className).not.toContain("has-[:focus-visible]:ring-2");
  expect(authMode.parentElement!.className).toContain("has-[:focus-visible]:ring-2");
  expect(screen.getByLabelText("Access Token")).toBeTruthy();
  expect(screen.getByLabelText("Endpoint URL")).toBeTruthy();
  expect(screen.getByLabelText("Timeout Seconds")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Strict TLS" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  // Hidden because authMode !== "iam"
  expect(screen.queryByLabelText("PEM Bundle")).toBeNull();

  // Submit button stays disabled until every visible required field is filled
  const submitButton = screen.getByRole("button", {
    name: "Connect Provider",
  }) as HTMLButtonElement;
  expect(submitButton.disabled).toBe(true);

  // Fill required fields and submit
  fireEvent.change(screen.getByLabelText("Project Name"), { target: { value: "demo-proj" } });
  expect(submitButton.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Access Token"), { target: { value: "secret-123" } });
  expect(submitButton.disabled).toBe(false);
  fireEvent.click(submitButton);

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderConnect).toHaveBeenCalledWith({
    extensionId: "builtin/test-provider",
    providerId: "test-provider",
    config: {
      authMode: "token",
      project: "demo-proj",
      endpoint: "https://gateway.example/v1",
      timeoutSec: 30,
      strictTls: true,
    },
    credentials: {
      token: "secret-123",
    },
    primeCatalog: true,
    setActiveModel: true,
  });

  // Catalog-only provider closes immediately after connect without a model import step.
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("test-provider");
  expect(props.onProviderModelsRefresh).not.toHaveBeenCalled();
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
  expect(screen.queryByText("Model Alpha")).toBeNull();
});

test("auto-launches headless provider-instance auth and handles open-url, device-code, and completed", async () => {
  let resolvePoll1: (val: unknown) => void = () => {};
  let resolvePoll2: (val: unknown) => void = () => {};
  let pollCount = 0;

  const onProviderAuthBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-1",
    instanceId: "oauth-inst",
    status: "pending",
    step: {
      type: "open-url",
      url: "https://auth.example/authorize?state=1",
      message: "Continue signing in with your browser.",
      requiresLoopback: false,
    },
  });
  const onProviderAuthPoll = vi.fn().mockImplementation(() => {
    pollCount += 1;
    if (pollCount === 1) {
      return new Promise((resolve) => {
        resolvePoll1 = resolve;
      });
    }
    return new Promise((resolve) => {
      resolvePoll2 = resolve;
    });
  });

  const contribution = makeContribution({
    providerId: "oauth-provider",
    displayName: "OAuth Cloud",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  const props = renderDialog(contribution, {
    onProviderAuthBegin,
    onProviderAuthPoll,
  });

  // Step 1: open-url auto-opens external URL and shows manual open button
  await waitFor(() => expect(onProviderAuthBegin).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(props.onOpenExternalUrl).toHaveBeenCalledWith("https://auth.example/authorize?state=1"),
  );
  expect(screen.getByRole("button", { name: "Open Authorization Page" })).toBeTruthy();

  // Step 2: device-code renders copyable code + verification URL
  resolvePoll1({
    sessionId: "auth-1",
    instanceId: "oauth-inst",
    status: "pending",
    step: {
      type: "device-code",
      userCode: "ABCD-EFGH",
      verificationUrl: "https://auth.example/device",
      message: "Enter this code on the verification page.",
    },
  });

  await waitFor(() => expect(screen.getByText("ABCD-EFGH")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Copy Code" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Authorization Page" })).toBeTruthy();

  // Step 3: completed persists the instance, adds all catalog models directly, and closes
  resolvePoll2({
    sessionId: "auth-1",
    instanceId: "oauth-inst",
    status: "completed",
    step: {
      type: "completed",
      configPatch: { accountId: "acct-42" },
    },
  });

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderConnect).toHaveBeenCalledWith({
    extensionId: "builtin/test-provider",
    providerId: "oauth-provider",
    instanceId: "oauth-inst",
    config: { accountId: "acct-42" },
    skipTestConnection: true,
    primeCatalog: true,
    setActiveModel: true,
  });
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("test-provider");
  expect(props.onProviderModelsRefresh).not.toHaveBeenCalled();
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
  expect(screen.queryByText("Model Alpha")).toBeNull();
});

test("failed headless auth displays error message and allows retry", async () => {
  const onProviderAuthBegin = vi
    .fn()
    .mockResolvedValueOnce({
      sessionId: "auth-fail",
      instanceId: "oauth-inst",
      status: "failed",
      step: { type: "failed", message: "Authorization timed out." },
    })
    .mockResolvedValueOnce({
      sessionId: "auth-ok",
      instanceId: "oauth-inst",
      status: "completed",
      step: { type: "completed" },
    });

  const contribution = makeContribution({
    providerId: "oauth-provider",
    displayName: "OAuth Cloud",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  const props = renderDialog(contribution, { onProviderAuthBegin });

  await waitFor(() => expect(screen.getByText("Authorization timed out.")).toBeTruthy());
  const retryButton = screen.getByRole("button", { name: "Try Again" });
  fireEvent.click(retryButton);

  await waitFor(() => expect(onProviderAuthBegin).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
});

test("setupView opens extension view host and persists returned config and credentials", async () => {
  openExtensionViewMock.mockResolvedValue({
    label: "Custom Account",
    config: { region: "us-east-1" },
    credentials: { accessKey: "AKIA-DEMO" },
  });

  const contribution = makeContribution({
    extensionId: "partner/setup-ext",
    providerId: "setup-provider",
    displayName: "Setup Provider",
    setupView: "connect-wizard",
    connectForm: { fields: [] },
  });

  const props = renderDialog(contribution);

  await waitFor(() => expect(openExtensionViewMock).toHaveBeenCalledTimes(1));
  expect(openExtensionViewMock).toHaveBeenCalledWith({
    extensionId: "partner/setup-ext",
    viewId: "connect-wizard",
    title: "Setup Provider",
    params: { providerId: "setup-provider" },
  });
  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderConnect).toHaveBeenCalledWith({
    extensionId: "partner/setup-ext",
    providerId: "setup-provider",
    label: "Custom Account",
    config: { region: "us-east-1" },
    credentials: { accessKey: "AKIA-DEMO" },
    primeCatalog: true,
    setActiveModel: true,
  });
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("test-provider");
  expect(props.onProviderModelsRefresh).not.toHaveBeenCalled();
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("manual-only provider supports entering a model with optional context length", async () => {
  const contribution = makeContribution({
    displayName: "Manual Endpoint",
    connectForm: {
      fields: [
        {
          key: "apiBase",
          kind: "url",
          target: "config",
          label: "Endpoint URL",
          required: true,
        },
      ],
    },
    models: {
      catalog: false,
      manual: true,
    },
  });

  const props = renderDialog(contribution);
  fireEvent.change(screen.getByLabelText("Endpoint URL"), {
    target: { value: "http://127.0.0.1:8080/v1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderModelsRefresh).not.toHaveBeenCalled();

  expect(screen.queryByLabelText("Max Output Tokens")).toBeNull();
  fireEvent.change(screen.getByLabelText("Model Name"), { target: { value: "local-7b" } });
  fireEvent.change(screen.getByLabelText("Context length"), { target: { value: "32768" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(props.onProviderManualModelsAdd).toHaveBeenCalledTimes(1));
  expect(props.onProviderManualModelsAdd).toHaveBeenCalledWith({
    instanceId: "test-provider",
    models: [
      {
        name: "local-7b",
        profile: {
          capabilities: ["languageModel", "image"],
          contextLength: 32768,
        },
      },
    ],
    setActiveModel: true,
  });
});

test("preserves existingLabel when reconnecting", async () => {
  const contribution = makeContribution();
  const props = renderDialog(contribution, {
    existingInstanceId: "test-provider-work",
    existingLabel: "Work Account",
  });

  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-new-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderConnect).toHaveBeenCalledWith({
    extensionId: "builtin/test-provider",
    providerId: "test-provider",
    instanceId: "test-provider-work",
    label: "Work Account",
    credentials: { apiKey: "sk-new-key" },
    primeCatalog: true,
    setActiveModel: true,
  });
});

test("autoStartAuth completes cleanly under React StrictMode double-mount without deadlocking", async () => {
  let beginCount = 0;
  const onProviderAuthBegin = vi.fn().mockImplementation(async () => {
    beginCount += 1;
    return {
      sessionId: `auth-strict-${beginCount}`,
      instanceId: "oauth-strict",
      status: "completed",
      step: { type: "completed" },
    };
  });

  const contribution = makeContribution({
    providerId: "oauth-strict",
    displayName: "OAuth Strict",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  const props: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect: vi.fn().mockResolvedValue({ instance: { id: "oauth-strict" } }),
    onProviderModelsRefresh: vi.fn().mockResolvedValue({
      models: [{ name: "strict-model", displayName: "Strict Model" }],
      refreshedAtUnixMs: 1000,
    }),
    onProviderManualModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
    onProviderAuthBegin,
    onProviderAuthPoll: vi.fn(),
    onProviderAuthCancel: vi.fn().mockResolvedValue({ ok: true }),
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  render(
    <StrictMode>
      <ProviderConnectDialog {...props} />
    </StrictMode>,
  );

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("oauth-strict");
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
  expect(props.onProviderAuthCancel).toHaveBeenCalledWith({ sessionId: "auth-strict-1" });
});

test("setupView completes cleanly under React StrictMode and renders progress/error recovery without falling back to empty form", async () => {
  openExtensionViewMock.mockResolvedValue({
    config: { region: "us-west-2" },
    credentials: { accessKey: "AKIA-STRICT" },
  });

  let rejectFirstConnect: ((err: Error) => void) | undefined;
  const onProviderConnect = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirstConnect = reject;
        }),
    )
    .mockResolvedValueOnce({ instance: { id: "setup-strict" } });

  const contribution = makeContribution({
    extensionId: "partner/setup-strict",
    providerId: "setup-strict",
    displayName: "Setup Strict",
    setupView: "connect-wizard",
    connectForm: { fields: [] },
  });

  const props: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect,
    onProviderModelsRefresh: vi.fn().mockResolvedValue({
      models: [{ name: "setup-model", displayName: "Setup Model" }],
      refreshedAtUnixMs: 1000,
    }),
    onProviderManualModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
    onProviderAuthBegin: vi.fn(),
    onProviderAuthPoll: vi.fn(),
    onProviderAuthCancel: vi.fn().mockResolvedValue({ ok: true }),
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  render(
    <StrictMode>
      <ProviderConnectDialog {...props} />
    </StrictMode>,
  );

  // While onProviderConnect is pending, submitting UI is rendered rather than returning null.
  await waitFor(() => expect(onProviderConnect).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("dialog", { name: "Connect Setup Strict" })).toBeTruthy();

  // If connect fails, stay in setup-view with error alert and Try Again (not empty form phase).
  rejectFirstConnect!(new Error("Connection refused"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Connection refused"));
  expect(screen.queryByRole("button", { name: "Connect Provider" })).toBeNull();

  // Clicking Try Again re-launches setupView and succeeds, closing immediately for catalog-only.
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  await waitFor(() => expect(onProviderConnect).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("setup-strict");
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("hybrid catalog+manual provider closes immediately when catalog discovery yields models", async () => {
  const contribution = makeContribution({
    displayName: "Hybrid Cloud",
    models: { catalog: true, manual: true },
  });
  const props = renderDialog(contribution);

  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(props.onProviderModelsRefresh).toHaveBeenCalledWith(
      { instanceId: "test-provider", force: false },
      { reportError: false },
    ),
  );
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("test-provider");
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("hybrid catalog+manual provider falls back directly to manual model entry when catalog discovery returns 0 models or fails", async () => {
  const onProviderModelsRefresh = vi.fn().mockResolvedValueOnce({
    instanceId: "test-provider",
    models: [],
  });

  const contribution = makeContribution({
    displayName: "Hybrid Cloud",
    models: { catalog: true, manual: true },
  });
  const props = renderDialog(contribution, { onProviderModelsRefresh });

  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(screen.getByLabelText("Model Name")).toBeTruthy());
  expect(onProviderModelsRefresh).toHaveBeenCalledWith(
    { instanceId: "test-provider", force: false },
    { reportError: false },
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("hybrid catalog+manual provider falls back cleanly to manual entry without error when catalog discovery rejects", async () => {
  const onProviderModelsRefresh = vi.fn().mockRejectedValueOnce(new Error("Discovery unavailable"));

  const contribution = makeContribution({
    displayName: "Hybrid Cloud",
    models: { catalog: true, manual: true },
  });
  const props = renderDialog(contribution, { onProviderModelsRefresh });

  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(screen.getByLabelText("Model Name")).toBeTruthy());
  expect(onProviderModelsRefresh).toHaveBeenCalledWith(
    { instanceId: "test-provider", force: false },
    { reportError: false },
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("connect failure after connectForm submit keeps the form open and allows retry", async () => {
  const onProviderConnect = vi
    .fn()
    .mockRejectedValueOnce(new Error("Upstream 503"))
    .mockResolvedValueOnce({ instance: { id: "test-provider" } });

  const contribution = makeContribution({
    models: { catalog: true, manual: false },
  });
  const props = renderDialog(contribution, { onProviderConnect });

  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Upstream 503"));
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(onProviderConnect).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("test-provider");
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("manual model form validates Context length with a positive-integer error", async () => {
  const contribution = makeContribution({
    connectForm: { fields: [] },
    models: { catalog: false, manual: true },
  });
  const props = renderDialog(contribution, {
    existingInstanceId: "manual-inst",
    initialPhase: "models",
  });

  expect(screen.queryByLabelText("Max Output Tokens")).toBeNull();
  fireEvent.change(screen.getByLabelText("Model Name"), { target: { value: "custom-model" } });
  fireEvent.change(screen.getByLabelText("Context length"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(screen.getByRole("alert").textContent).toBe("Context length must be a positive integer.");
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
});

test("open-url without custom message renders localized waiting copy in non-English locales", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  const onProviderAuthBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-zh-wait",
    instanceId: "oauth-inst",
    status: "running",
    step: {
      type: "open-url",
      url: "https://auth.example/authorize?state=zh",
      requiresLoopback: false,
    },
  });
  const onProviderAuthPoll = vi.fn().mockReturnValue(new Promise(() => {}));

  const contribution = makeContribution({
    providerId: "oauth-provider",
    displayName: "OAuth Cloud",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  renderDialog(contribution, { onProviderAuthBegin, onProviderAuthPoll });

  await waitFor(() => expect(screen.getByRole("button", { name: "打开授权页面" })).toBeTruthy());
  expect(screen.getByText("正在等待授权…")).toBeTruthy();
});

test("localizes neutral authorization error codes and falls back to raw message for unknown codes", async () => {
  await i18n.changeLanguage("zh-Hans-CN");

  const cases: Array<{ code?: string; message: string; expected: string }> = [
    {
      code: "timeout",
      message: "Raw English timeout",
      expected: "授权已超时，请重试。",
    },
    {
      code: "cancelled",
      message: "Raw English cancelled",
      expected: "授权已取消。",
    },
    {
      code: "access_denied",
      message: "Raw English declined",
      expected: "授权已被拒绝。",
    },
    {
      code: "scope_not_authorized",
      message: "Raw English scope error",
      expected: "未授予所需权限，请重新登录并允许访问。",
    },
    {
      code: "invalid_client",
      message: "Raw English client error",
      expected: "无法验证客户端注册信息，请重新尝试连接。",
    },
    {
      code: "loopback_unavailable",
      message: "Raw English loopback error",
      expected: "远程访问时无法使用本地回环回调授权。请在本机连接或改用其他认证方式。",
    },
    {
      code: "custom_unknown_code",
      message: "Upstream diagnostic detail.",
      expected: "Upstream diagnostic detail.",
    },
  ];

  const contribution = makeContribution({
    providerId: "oauth-provider",
    displayName: "OAuth Cloud",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  for (const testCase of cases) {
    const onProviderAuthBegin = vi.fn().mockResolvedValue({
      sessionId: `auth-${testCase.code ?? "none"}`,
      instanceId: "oauth-inst",
      status: "failed",
      step: {
        type: "failed",
        ...(testCase.code ? { code: testCase.code } : {}),
        message: testCase.message,
      },
    });

    const { unmount } = render(
      <ProviderConnectDialog
        contribution={contribution}
        open={true}
        onOpenChange={vi.fn()}
        onProviderConnect={vi.fn()}
        onProviderModelsRefresh={vi.fn()}
        onProviderManualModelsAdd={vi.fn()}
        onProviderAuthBegin={onProviderAuthBegin}
        onProviderAuthPoll={vi.fn()}
        onProviderAuthCancel={vi.fn().mockResolvedValue({ ok: true })}
        onOpenExternalUrl={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(testCase.expected));
    unmount();
  }
});

test("reconnect dialog pre-fills managed fields, allows clearing optional fields, and omits hidden conditional fields when submitting", async () => {
  const contribution = makeContribution({
    extensionId: "built-in/custom",
    providerId: "custom",
    displayName: "Custom Provider",
    models: { catalog: false, manual: true },
    connectForm: {
      fields: [
        {
          key: "protocol",
          kind: "select",
          target: "config",
          label: "Protocol",
          default: "chat-completions",
          required: true,
          options: [
            { value: "chat-completions", label: "Chat Completions" },
            { value: "responses", label: "Responses" },
          ],
        },
        {
          key: "baseUrl",
          kind: "url",
          target: "config",
          label: "Base URL",
          required: true,
        },
        {
          key: "organization",
          kind: "string",
          target: "config",
          label: "Organization",
          required: false,
        },
        {
          key: "responsesNote",
          kind: "string",
          target: "config",
          label: "Responses Note",
          required: false,
          visibleWhen: { field: "protocol", equals: "responses" },
        },
      ],
    },
  });

  const props = renderDialog(contribution, {
    existingInstanceId: "custom",
    existingConfig: {
      protocol: "responses",
      baseUrl: "https://proxy.example/v1",
      organization: "org-old",
      responsesNote: "old-note",
      headersJson: '{"X-Team":"alpha"}',
    },
    onProviderConnect: vi.fn().mockResolvedValue({
      instance: { id: "custom" },
    }),
  });

  // Pre-filled managed fields are rendered; clearing optional field and switching protocol hides conditional field.
  const orgInput = screen.getByLabelText("Organization") as HTMLInputElement;
  expect(orgInput.value).toBe("org-old");
  expect((screen.getByLabelText("Responses Note") as HTMLInputElement).value).toBe("old-note");

  fireEvent.click(screen.getByRole("combobox", { name: "Protocol" }));
  fireEvent.click(screen.getByRole("option", { name: "Chat Completions" }));
  expect(screen.queryByLabelText("Responses Note")).toBeNull();

  fireEvent.change(orgInput, { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Base URL"), {
    target: { value: "https://proxy.example/v2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderConnect).toHaveBeenCalledWith({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "custom",
    config: {
      protocol: "chat-completions",
      baseUrl: "https://proxy.example/v2",
    },
    primeCatalog: false,
    setActiveModel: true,
  });
});
