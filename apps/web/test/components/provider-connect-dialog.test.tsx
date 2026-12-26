/** @vitest-environment jsdom */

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
    capabilities: ["chat"],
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

test("submits the visible form fields for the selected auth mode", async () => {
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
            { value: "token", label: "Token" },
            { value: "custom", label: "Custom" },
            { value: "iam", label: "IAM" },
          ],
        },
        {
          key: "project",
          kind: "string",
          target: "config",
          label: "Project Name",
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
  expect(screen.getByLabelText("Access Token")).toBeTruthy();
  expect(screen.getByLabelText("Endpoint URL")).toBeTruthy();
  expect(screen.getByLabelText("Timeout Seconds")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Strict TLS" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(screen.queryByLabelText("PEM Bundle")).toBeNull();

  const submitButton = screen.getByRole("button", {
    name: "Connect Provider",
  }) as HTMLButtonElement;
  expect(submitButton.disabled).toBe(true);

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

  await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  expect(props.onConnected).toHaveBeenCalledWith("test-provider");
  expect(props.onProviderModelsRefresh).not.toHaveBeenCalled();
  expect(props.onProviderManualModelsAdd).not.toHaveBeenCalled();
  expect(screen.queryByText("Model Alpha")).toBeNull();
});

test("waits for a masked single-use code without forwarding it to provider configuration", async () => {
  const session = { sessionId: "auth-code", instanceId: "test-provider", status: "running" };
  const onProviderAuthBegin = vi.fn().mockResolvedValue({ ...session, step: { type: "waiting" } });
  const onProviderAuthPoll = vi
    .fn()
    .mockResolvedValueOnce({
      ...session,
      step: { type: "authorization-code", url: "https://auth.example/code" },
    })
    .mockResolvedValueOnce({
      ...session,
      status: "completed",
      step: { type: "completed", credentialSlots: [] },
    });
  const props = renderDialog(
    makeContribution({ connectForm: { fields: [] }, authorization: "oauth" }),
    {
      onProviderAuthBegin,
      onProviderAuthPoll,
    },
  );
  const field = await screen.findByLabelText<HTMLInputElement>("Authorization Code");
  expect(field.type).toBe("password");
  expect(onProviderAuthPoll).toHaveBeenCalledTimes(1);
  expect(props.onOpenExternalUrl).toHaveBeenCalledExactlyOnceWith("https://auth.example/code");
  fireEvent.change(field, { target: { value: " test-code " } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(onProviderAuthPoll).toHaveBeenLastCalledWith({
    sessionId: "auth-code",
    advance: true,
    authorizationCode: "test-code",
  });
  expect(onProviderAuthPoll).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(vi.mocked(props.onProviderConnect).mock.calls)).not.toContain("test-code");
});

test("closing an authorization-code prompt cancels the session without advancing", async () => {
  const props = renderDialog(
    makeContribution({ connectForm: { fields: [] }, authorization: "oauth" }),
    {
      onProviderAuthBegin: vi.fn().mockResolvedValue({
        sessionId: "auth-code",
        instanceId: "test-provider",
        status: "running",
        step: { type: "authorization-code", url: "https://auth.example/code" },
      }),
    },
  );
  await screen.findByLabelText("Authorization Code");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(props.onProviderAuthCancel).toHaveBeenCalledExactlyOnceWith({ sessionId: "auth-code" });
  expect(props.onProviderAuthPoll).not.toHaveBeenCalled();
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

  await waitFor(() => expect(onProviderAuthBegin).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(props.onOpenExternalUrl).toHaveBeenCalledWith("https://auth.example/authorize?state=1"),
  );
  expect(screen.getByRole("button", { name: "Open Authorization Page" })).toBeTruthy();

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

test("saves a provider operation by its ID when it is the only output capability", async () => {
  const contribution = makeContribution({
    capabilities: [],
    models: { catalog: false, manual: true },
    modelCapabilities: [
      {
        id: "illustration",
        extensionId: "built-in/illustrator",
        displayName: "Draw Illustration",
        description: "Draw an illustration from text",
        tool: { server: "illustrator", name: "draw" },
        output: "image",
        headlines: { "en-US": { default: "Draw Illustration" } },
      },
    ],
  });
  const props = renderDialog(contribution, {
    existingInstanceId: "manual-inst",
    initialPhase: "models",
  });
  fireEvent.change(screen.getByLabelText("Model Name"), { target: { value: "drawing-model" } });
  expect(screen.getByRole("button", { name: "Remove Draw Illustration" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(props.onProviderManualModelsAdd).toHaveBeenCalledWith({
      instanceId: "manual-inst",
      models: [{ name: "drawing-model", profile: { capabilities: ["illustration"] } }],
      setActiveModel: true,
    }),
  );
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

  await waitFor(() => expect(onProviderConnect).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("dialog", { name: "Connect Setup Strict" })).toBeTruthy();

  rejectFirstConnect!(new Error("Connection refused"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Connection refused"));
  expect(screen.queryByRole("button", { name: "Connect Provider" })).toBeNull();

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

test("parent callback identity changes during active headless auth do not abort or restart auth", async () => {
  let resolvePoll!: (value: unknown) => void;
  const onProviderAuthBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-stable-1",
    instanceId: "oauth-inst",
    status: "pending",
    step: {
      type: "open-url",
      url: "https://auth.example/authorize?state=stable",
      requiresLoopback: false,
    },
  });
  const onProviderAuthPoll = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
  );
  const initialCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const initialOpenExternal = vi.fn().mockResolvedValue(undefined);
  const initialConnect = vi.fn().mockResolvedValue({ instance: { id: "oauth-inst" } });
  const initialRefresh = vi.fn().mockResolvedValue({ models: [], refreshedAtUnixMs: 1000 });
  const initialOpenChange = vi.fn();
  const initialConnected = vi.fn();

  const contribution = makeContribution({
    providerId: "oauth-provider",
    displayName: "OAuth Cloud",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  const baseProps: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: initialOpenChange,
    onProviderConnect: initialConnect,
    onProviderModelsRefresh: initialRefresh,
    onProviderManualModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
    onProviderAuthBegin,
    onProviderAuthPoll,
    onProviderAuthCancel: initialCancel,
    onOpenExternalUrl: initialOpenExternal,
    onConnected: initialConnected,
  };

  const { rerender } = render(<ProviderConnectDialog {...baseProps} />);

  await waitFor(() => expect(onProviderAuthBegin).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(onProviderAuthPoll).toHaveBeenCalledTimes(1));
  expect(initialOpenExternal).toHaveBeenCalledTimes(1);

  const nextCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const nextOpenExternal = vi.fn().mockResolvedValue(undefined);
  const nextOpenChange = vi.fn();
  const nextConnected = vi.fn();
  const nextRefresh = vi.fn().mockResolvedValue({ models: [], refreshedAtUnixMs: 2000 });

  rerender(
    <ProviderConnectDialog
      {...baseProps}
      onOpenChange={nextOpenChange}
      onProviderModelsRefresh={nextRefresh}
      onProviderAuthCancel={nextCancel}
      onOpenExternalUrl={nextOpenExternal}
      onConnected={nextConnected}
    />,
  );

  expect(onProviderAuthBegin).toHaveBeenCalledTimes(1);
  expect(initialCancel).not.toHaveBeenCalled();
  expect(nextCancel).not.toHaveBeenCalled();
  expect(nextOpenExternal).not.toHaveBeenCalled();

  resolvePoll({
    sessionId: "auth-stable-1",
    instanceId: "oauth-inst",
    status: "completed",
    step: { type: "completed" },
  });

  await waitFor(() => expect(initialConnect).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(initialOpenChange).toHaveBeenCalledWith(false));
  expect(initialCancel).not.toHaveBeenCalled();
  expect(nextCancel).not.toHaveBeenCalled();
});

test("failed headless auth does not auto-retry on callback identity changes, and close or unmount cancels active auth cleanly", async () => {
  const contribution = makeContribution({
    providerId: "oauth-provider",
    displayName: "OAuth Cloud",
    connectForm: { fields: [] },
    authorization: "oauth",
  });

  const failedBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-failed-1",
    instanceId: "oauth-inst",
    status: "failed",
    step: { type: "failed", message: "Authorization failed." },
  });
  const failedProps: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect: vi.fn(),
    onProviderModelsRefresh: vi.fn(),
    onProviderManualModelsAdd: vi.fn(),
    onProviderAuthBegin: failedBegin,
    onProviderAuthPoll: vi.fn(),
    onProviderAuthCancel: vi.fn().mockResolvedValue({ ok: true as const }),
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  const failedView = render(<ProviderConnectDialog {...failedProps} />);
  await waitFor(() => expect(screen.getByText("Authorization failed.")).toBeTruthy());

  failedView.rerender(
    <ProviderConnectDialog
      {...failedProps}
      onOpenChange={vi.fn()}
      onProviderAuthCancel={vi.fn().mockResolvedValue({ ok: true as const })}
      onConnected={vi.fn()}
    />,
  );
  expect(failedBegin).toHaveBeenCalledTimes(1);
  failedView.unmount();

  const closeBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-close-1",
    instanceId: "oauth-inst",
    status: "pending",
    step: {
      type: "open-url",
      url: "https://auth.example/authorize?state=close",
      requiresLoopback: false,
    },
  });
  const closePoll = vi.fn().mockReturnValue(new Promise(() => {}));
  const initialCloseCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const latestCloseCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const closeProps: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect: vi.fn(),
    onProviderModelsRefresh: vi.fn(),
    onProviderManualModelsAdd: vi.fn(),
    onProviderAuthBegin: closeBegin,
    onProviderAuthPoll: closePoll,
    onProviderAuthCancel: initialCloseCancel,
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  const closeView = render(<ProviderConnectDialog {...closeProps} />);
  await waitFor(() => expect(closePoll).toHaveBeenCalledTimes(1));

  closeView.rerender(
    <ProviderConnectDialog {...closeProps} onProviderAuthCancel={latestCloseCancel} />,
  );
  expect(initialCloseCancel).not.toHaveBeenCalled();
  expect(latestCloseCancel).not.toHaveBeenCalled();

  closeView.rerender(
    <ProviderConnectDialog {...closeProps} open={false} onProviderAuthCancel={latestCloseCancel} />,
  );
  expect(latestCloseCancel).toHaveBeenCalledTimes(1);
  expect(latestCloseCancel).toHaveBeenCalledWith({ sessionId: "auth-close-1" });
  closeView.unmount();

  const unmountBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-unmount-1",
    instanceId: "oauth-inst",
    status: "pending",
    step: {
      type: "open-url",
      url: "https://auth.example/authorize?state=unmount",
      requiresLoopback: false,
    },
  });
  const unmountPoll = vi.fn().mockReturnValue(new Promise(() => {}));
  const initialUnmountCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const latestUnmountCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const unmountProps: ProviderConnectDialogProps = {
    contribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect: vi.fn(),
    onProviderModelsRefresh: vi.fn(),
    onProviderManualModelsAdd: vi.fn(),
    onProviderAuthBegin: unmountBegin,
    onProviderAuthPoll: unmountPoll,
    onProviderAuthCancel: initialUnmountCancel,
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  const unmountView = render(<ProviderConnectDialog {...unmountProps} />);
  await waitFor(() => expect(unmountPoll).toHaveBeenCalledTimes(1));

  unmountView.rerender(
    <ProviderConnectDialog {...unmountProps} onProviderAuthCancel={latestUnmountCancel} />,
  );
  expect(initialUnmountCancel).not.toHaveBeenCalled();
  expect(latestUnmountCancel).not.toHaveBeenCalled();

  unmountView.unmount();
  expect(latestUnmountCancel).toHaveBeenCalledTimes(1);
  expect(latestUnmountCancel).toHaveBeenCalledWith({ sessionId: "auth-unmount-1" });

  const formAuthContribution = makeContribution({
    providerId: "oauth-prefield",
    displayName: "OAuth Prefield",
    authorization: "oauth",
    connectForm: {
      fields: [
        {
          key: "tenant",
          kind: "string",
          target: "config",
          label: "Tenant",
          required: true,
        },
      ],
    },
  });
  const formBegin = vi.fn().mockResolvedValue({
    sessionId: "auth-form-1",
    instanceId: "oauth-prefield-inst",
    status: "pending",
    step: {
      type: "open-url",
      url: "https://auth.example/authorize?state=form",
      requiresLoopback: false,
    },
  });
  const formPoll = vi.fn().mockReturnValue(new Promise(() => {}));
  const initialFormCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const latestFormCancel = vi.fn().mockResolvedValue({ ok: true as const });
  const formProps: ProviderConnectDialogProps = {
    contribution: formAuthContribution,
    open: true,
    onOpenChange: vi.fn(),
    onProviderConnect: vi.fn(),
    onProviderModelsRefresh: vi.fn(),
    onProviderManualModelsAdd: vi.fn(),
    onProviderAuthBegin: formBegin,
    onProviderAuthPoll: formPoll,
    onProviderAuthCancel: initialFormCancel,
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  const formView = render(<ProviderConnectDialog {...formProps} />);
  fireEvent.change(screen.getByLabelText("Tenant"), { target: { value: "acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(formPoll).toHaveBeenCalledTimes(1));

  formView.rerender(
    <ProviderConnectDialog {...formProps} onProviderAuthCancel={latestFormCancel} />,
  );
  expect(initialFormCancel).not.toHaveBeenCalled();
  expect(latestFormCancel).not.toHaveBeenCalled();

  formView.unmount();
  expect(latestFormCancel).toHaveBeenCalledTimes(1);
  expect(latestFormCancel).toHaveBeenCalledWith({ sessionId: "auth-form-1" });
});

test("setupView ignores existingConfig and callback identity churn while active or failed, and cancels on close or unmount", async () => {
  let resolveView!: (value: unknown) => void;
  openExtensionViewMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveView = resolve;
      }),
  );

  const contribution = makeContribution({
    extensionId: "partner/setup-ext",
    providerId: "setup-provider",
    displayName: "Setup Provider",
    setupView: "connect-wizard",
    connectForm: { fields: [] },
  });

  const initialConnect = vi.fn().mockResolvedValue({ instance: { id: "setup-provider" } });
  const initialOpenChange = vi.fn();
  const baseProps: ProviderConnectDialogProps = {
    contribution,
    existingConfig: { region: "us-east-1" },
    open: true,
    onOpenChange: initialOpenChange,
    onProviderConnect: initialConnect,
    onProviderModelsRefresh: vi.fn().mockResolvedValue({ models: [], refreshedAtUnixMs: 1000 }),
    onProviderManualModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
    onProviderAuthBegin: vi.fn(),
    onProviderAuthPoll: vi.fn(),
    onProviderAuthCancel: vi.fn().mockResolvedValue({ ok: true as const }),
    onOpenExternalUrl: vi.fn().mockResolvedValue(undefined),
    onConnected: vi.fn(),
  };

  const { rerender, unmount } = render(<ProviderConnectDialog {...baseProps} />);
  await waitFor(() => expect(openExtensionViewMock).toHaveBeenCalledTimes(1));

  rerender(
    <ProviderConnectDialog
      {...baseProps}
      existingConfig={{ region: "us-east-1" }}
      onOpenChange={vi.fn()}
      onProviderConnect={vi.fn().mockResolvedValue({ instance: { id: "setup-provider" } })}
      onConnected={vi.fn()}
    />,
  );
  expect(openExtensionViewMock).toHaveBeenCalledTimes(1);

  resolveView({
    label: "Workspace Account",
    config: { region: "us-east-1" },
    credentials: { token: "tok-1" },
  });

  await waitFor(() => expect(initialConnect).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(initialOpenChange).toHaveBeenCalledWith(false));
  unmount();

  openExtensionViewMock.mockResolvedValueOnce({
    config: { region: "eu-west-1" },
    credentials: { token: "tok-2" },
  });
  const failingConnect = vi.fn().mockRejectedValue(new Error("Setup rejected"));
  const failedProps: ProviderConnectDialogProps = {
    ...baseProps,
    existingConfig: { region: "eu-west-1" },
    onProviderConnect: failingConnect,
  };
  const failedView = render(<ProviderConnectDialog {...failedProps} />);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Setup rejected"));

  failedView.rerender(
    <ProviderConnectDialog
      {...failedProps}
      existingConfig={{ region: "eu-west-1" }}
      onOpenChange={vi.fn()}
      onConnected={vi.fn()}
    />,
  );
  expect(openExtensionViewMock).toHaveBeenCalledTimes(2);
  failedView.unmount();

  let resolveCancelledView!: (value: unknown) => void;
  openExtensionViewMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveCancelledView = resolve;
      }),
  );
  const cancelledConnect = vi.fn().mockResolvedValue({ instance: { id: "setup-provider" } });
  const cancelledOpenChange = vi.fn();
  const cancelledProps: ProviderConnectDialogProps = {
    ...baseProps,
    onProviderConnect: cancelledConnect,
    onOpenChange: cancelledOpenChange,
  };
  const cancelView = render(<ProviderConnectDialog {...cancelledProps} />);
  await waitFor(() => expect(openExtensionViewMock).toHaveBeenCalledTimes(3));

  cancelView.rerender(<ProviderConnectDialog {...cancelledProps} open={false} />);
  resolveCancelledView({
    config: { region: "ap-south-1" },
    credentials: { token: "tok-3" },
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(cancelledConnect).not.toHaveBeenCalled();
  expect(cancelledOpenChange).not.toHaveBeenCalled();
  cancelView.unmount();
});
