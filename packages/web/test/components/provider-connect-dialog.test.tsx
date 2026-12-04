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
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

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
import type { ProviderContributionSummaryDto } from "@/types";

beforeEach(() => {
  openExtensionViewMock.mockReset();
});

function makeContribution(
  overrides: Partial<ProviderContributionSummaryDto> = {},
): ProviderContributionSummaryDto {
  return {
    extensionId: "builtin/test-provider",
    providerId: "test-provider",
    displayName: "Test Provider",
    featured: false,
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
    onProviderModelsAdd: vi.fn().mockResolvedValue({
      added: [{ providerId: "test-provider", name: "model-alpha" }],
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
  // Minimalist dialog omits description/option hints, env hints, Learn more, and Display Name
  expect(screen.queryByText("Identifier for your workspace project.")).toBeNull();
  expect(screen.queryByText("Authenticate with a static token.")).toBeNull();
  expect(screen.queryByText("Environment variable: GATEWAY_TOKEN")).toBeNull();
  expect(screen.queryByRole("button", { name: "Learn more" })).toBeNull();
  expect(screen.queryByLabelText("Display Name")).toBeNull();

  // Visible under default authMode="token": project, token, endpoint, timeoutSec, strictTls
  expect(screen.getByLabelText("Project Name")).toBeTruthy();
  expect(screen.getByLabelText("Access Token")).toBeTruthy();
  expect(screen.getByLabelText("Endpoint URL")).toBeTruthy();
  expect(screen.getByLabelText("Timeout Seconds")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Strict TLS" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  // Hidden because authMode !== "iam"
  expect(screen.queryByLabelText("PEM Bundle")).toBeNull();

  // Required asterisks use neutral gray rather than destructive red
  const asterisks = screen.getAllByText("*");
  expect(asterisks.length).toBeGreaterThan(0);
  for (const asterisk of asterisks) {
    expect(asterisk.className).toContain("text-muted-foreground");
    expect(asterisk.className).not.toContain("text-destructive");
  }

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
    primeCatalog: false,
  });

  // Advances to catalog model selection
  await waitFor(() => expect(props.onProviderModelsRefresh).toHaveBeenCalledTimes(1));
  expect(screen.getByText("Model Alpha")).toBeTruthy();
  expect(screen.getByText("Model Beta")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(props.onProviderModelsAdd).toHaveBeenCalledTimes(1));
  expect(props.onProviderModelsAdd).toHaveBeenCalledWith({
    instanceId: "test-provider",
    models: [{ name: "model-alpha" }, { name: "model-beta" }],
    setActiveModel: true,
  });
  expect(props.onOpenChange).toHaveBeenCalledWith(false);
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
    authorization: {
      id: "oauth",
      scope: "provider-instance",
    },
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

  // Step 3: completed persists the instance and loads models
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
    primeCatalog: false,
  });
  await waitFor(() => expect(props.onProviderModelsRefresh).toHaveBeenCalledTimes(1));
  expect(screen.getByText("Model Alpha")).toBeTruthy();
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
    authorization: { id: "oauth", scope: "provider-instance" },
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
    primeCatalog: false,
  });
  await waitFor(() => expect(props.onProviderModelsRefresh).toHaveBeenCalledTimes(1));
});

test("manual-only provider supports entering a model with context and output limits", async () => {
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

  fireEvent.change(screen.getByLabelText("Model Name"), { target: { value: "local-7b" } });
  fireEvent.change(screen.getByLabelText("Context length"), { target: { value: "32768" } });
  fireEvent.change(screen.getByLabelText("Max Output Tokens"), { target: { value: "4096" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(props.onProviderModelsAdd).toHaveBeenCalledTimes(1));
  expect(props.onProviderModelsAdd).toHaveBeenCalledWith({
    instanceId: "test-provider",
    models: [
      {
        name: "local-7b",
        profile: {
          capabilities: ["languageModel", "image"],
          contextLength: 32768,
          outputLimit: 4096,
        },
      },
    ],
    setActiveModel: true,
  });
});

test("preserves existingLabel when reconnecting without rendering a Display Name input", async () => {
  const contribution = makeContribution();
  const props = renderDialog(contribution, {
    existingInstanceId: "test-provider-work",
    existingLabel: "Work Account",
  });

  expect(screen.queryByLabelText("Display Name")).toBeNull();
  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-new-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(props.onProviderConnect).toHaveBeenCalledTimes(1));
  expect(props.onProviderConnect).toHaveBeenCalledWith({
    extensionId: "builtin/test-provider",
    providerId: "test-provider",
    instanceId: "test-provider-work",
    label: "Work Account",
    credentials: { apiKey: "sk-new-key" },
    primeCatalog: false,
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
    onProviderModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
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
  await waitFor(() => expect(screen.getByText("Strict Model")).toBeTruthy());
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
    onProviderModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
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

  // Clicking Try Again re-launches setupView and succeeds.
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  await waitFor(() => expect(onProviderConnect).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText("Setup Model")).toBeTruthy());
});

test("catalog fetch failure in models phase shows error-only Retry button and recovers on retry", async () => {
  const onProviderModelsRefresh = vi
    .fn()
    .mockRejectedValueOnce(new Error("Upstream 503"))
    .mockResolvedValueOnce({
      models: [{ name: "recovered-model", displayName: "Recovered Model" }],
      refreshedAtUnixMs: 2000,
    });

  const contribution = makeContribution({
    models: { catalog: true, manual: false },
  });
  renderDialog(contribution, { onProviderModelsRefresh });

  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));

  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Upstream 503"));
  const retryButton = screen.getByRole("button", { name: "Retry" });
  expect(retryButton).toBeTruthy();

  fireEvent.click(retryButton);
  await waitFor(() => expect(screen.getByText("Recovered Model")).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("manual model form validates Max Output Tokens with a dedicated output-limit error", async () => {
  const contribution = makeContribution({
    connectForm: { fields: [] },
    models: { catalog: false, manual: true },
  });
  renderDialog(contribution, {
    existingInstanceId: "manual-inst",
    initialPhase: "models",
  });

  fireEvent.change(screen.getByLabelText("Model Name"), { target: { value: "custom-model" } });
  fireEvent.change(screen.getByLabelText("Max Output Tokens"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(screen.getByRole("alert").textContent).toBe(
    "Max output tokens must be a positive integer.",
  );
});
