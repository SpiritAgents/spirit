import type {
  ValidatedAutomationCreateInput,
  AutomationDefinition,
  AutomationExtensionTrigger,
  AutomationListItem,
  AutomationRun,
  AutomationTrigger,
  ValidatedAutomationUpdateInput,
} from "@spiritagent/automations";
import type {
  AutomationTriggerMenuPage,
  RegisteredAutomationTriggerContribution,
} from "@spiritagent/extension-sdk/automation";

export interface ContributedTrigger extends Omit<
  RegisteredAutomationTriggerContribution,
  "id" | "configuration" | "authorization"
> {
  configuration: "menu" | "none";
  authorization?: { configured: boolean };
}

export interface ResolveTriggerMenuRequest {
  kind: string;
  sessionId: string;
  path: string[];
  query?: string;
  page: number;
}

export interface CancelTriggerMenuRequest {
  sessionId: string;
}

export interface ValidateTriggerRequest {
  kind: string;
  config: AutomationExtensionTrigger["config"];
}

export interface AutomationDetail {
  definition: AutomationDefinition;
  runs: AutomationRun[];
}

export interface AutomationPageSnapshot {
  automationsList: AutomationListItem[];
  triggers: ContributedTrigger[];
}

export interface AutomationPageMethods {
  snapshot: { params: undefined; result: AutomationPageSnapshot };
  get: { params: { id: string }; result: AutomationDetail | undefined };
  create: { params: ValidatedAutomationCreateInput; result: void };
  update: { params: { id: string; patch: ValidatedAutomationUpdateInput }; result: void };
  delete: { params: { id: string }; result: void };
  resolveMenu: { params: ResolveTriggerMenuRequest; result: AutomationTriggerMenuPage };
  cancelMenu: { params: CancelTriggerMenuRequest; result: void };
  validate: { params: ValidateTriggerRequest; result: AutomationTrigger };
}
