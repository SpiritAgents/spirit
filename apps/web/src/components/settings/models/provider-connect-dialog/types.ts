import type { ProviderAuthorizationStepDto, ProviderConnectRequest } from "@spiritagent/api/types";

export type SetupViewResult = {
  dismissed?: boolean;
  config?: Record<string, unknown>;
  credentials?: Record<string, string>;
  label?: string;
  manualModels?: ProviderConnectRequest["manualModels"];
  skipTestConnection?: boolean;
};

export type ConnectPhase = "form" | "setup-view" | "auth" | "models";

export type ConnectDialogError =
  | { kind: "raw"; message: string }
  | { kind: "i18n"; key: string }
  | { kind: "field-required"; fieldKey: string };

export type ConnectAuthStepState =
  | ProviderAuthorizationStepDto
  | { type: "failed"; messageKey: string };

export type ConnectFormPayloadResult = {
  config: Record<string, unknown>;
  credentials: Record<string, string>;
  validationError?: ConnectDialogError;
};
