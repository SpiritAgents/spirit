/** Type-only contracts for the public APIs of the Automation extension. */
import type { SpiritModelEffort, SpiritModelRef } from "./contracts.js";

type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export type AutomationWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type AutomationTimeSchedule =
  | { kind: "hourly" }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: AutomationWeekday; hour: number; minute: number };

export interface AutomationExtensionTrigger {
  kind: `extension:${string}`;
  config: JsonObject;
  label: string;
  state?: JsonObject;
}

export type AutomationTrigger =
  | { kind: "time"; schedule: AutomationTimeSchedule }
  | AutomationExtensionTrigger;

type ApprovalLevel = "default" | "bypass-approval";

export interface AutomationDefinition {
  id: string;
  title: string;
  overview: string;
  trigger: AutomationTrigger;
  workspaceRoot: string;
  modelRef: SpiritModelRef;
  effort?: SpiritModelEffort;
  approvalLevel: ApprovalLevel;
  enabled: boolean;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  lastFiredAtUnixMs?: number;
  /** Last provider error observed while evaluating this trigger. */
  triggerError?: string;
}

export type AutomationRunStatus = "running" | "blocked" | "completed" | "failed";

export interface AutomationRun {
  id: string;
  automationId: string;
  sessionId: string;
  status: AutomationRunStatus;
  startedAtUnixMs: number;
  triggerEventId?: string;
  completedAtUnixMs?: number;
  error?: string;
}

export interface AutomationListItem {
  id: string;
  title: string;
  scheduleLabel: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  triggerError?: string;
  lastRunAtUnixMs?: number;
  updatedAtUnixMs: number;
}

/** Providers own the label and cursor. Callers only supply a kind and configuration. */
export type AutomationTriggerInput =
  | Extract<AutomationTrigger, { kind: "time" }>
  | Pick<AutomationExtensionTrigger, "kind" | "config">;

export interface AutomationCreateInput {
  title: string;
  overview: string;
  trigger: AutomationTriggerInput;
  workspaceRoot: string;
  modelRef: SpiritModelRef;
  effort?: SpiritModelEffort;
  approvalLevel: ApprovalLevel;
  enabled?: boolean;
}

export type AutomationUpdateInput = Partial<AutomationCreateInput>;

/** The version 1 API exported as `automation.tasks`. */
export interface AutomationTasksApi {
  list(): Promise<AutomationListItem[]>;
  get(id: string): Promise<{ definition: AutomationDefinition; runs: AutomationRun[] } | undefined>;
  create(input: AutomationCreateInput): Promise<AutomationDefinition>;
  update(id: string, patch: AutomationUpdateInput): Promise<AutomationDefinition>;
  delete(id: string): Promise<void>;
  /** Match a full ID, an unambiguous ID prefix, or an exact title. */
  toggle(
    selector: string,
    enabled?: boolean,
  ): Promise<Pick<AutomationDefinition, "id" | "title" | "enabled">>;
  /** Run a time-based automation now. Event automations require a provider event. */
  run(selector: string): Promise<{
    automationId: string;
    title: string;
    runId: string;
    sessionId: string;
    status: "running";
  }>;
}

export type AutomationTriggerIcon =
  | { type: "spirit"; name: string }
  | { type: "file"; path: string; monochrome?: boolean }
  | { type: "image"; dataUrl: string; monochrome?: boolean };

export interface AutomationTriggerContributionDefinition {
  id: string;
  name: string;
  description: string;
  icon: AutomationTriggerIcon;
  configuration?: "menu";
  inputSchema: JsonObject;
  authorization?: string;
}

export interface AutomationTriggerValidation {
  config: JsonObject;
  label: string;
}

export interface AutomationTriggerContext {
  locale: string;
  contributionId: string;
  signal: AbortSignal;
}

export interface AutomationTriggerValidateContext extends AutomationTriggerContext {
  config: JsonObject;
}

export type AutomationTriggerMenuItem =
  | {
      action: "submenu";
      id: string;
      label: string;
      description?: string;
      icon?: AutomationTriggerIcon;
      disabled?: boolean;
    }
  | {
      action: "select";
      id: string;
      label: string;
      description?: string;
      icon?: AutomationTriggerIcon;
      disabled?: boolean;
      config: JsonObject;
    };

export interface AutomationTriggerMenuPage {
  items: AutomationTriggerMenuItem[];
  searchPlaceholder?: string;
  hasMore?: boolean;
}

export interface AutomationTriggerMenuContext extends AutomationTriggerContext {
  path: string[];
  query?: string;
  page: number;
}

export interface AutomationTriggerPollTarget {
  automationId: string;
  config: JsonObject;
  state?: JsonObject;
}

export interface AutomationTriggerProviderEvent {
  id: string;
  summary: string;
  context?: JsonObject;
  checkpoint: JsonObject;
}

export interface AutomationTriggerPollResult {
  automationId: string;
  checkpoint?: JsonObject;
  events?: AutomationTriggerProviderEvent[];
  error?: string;
}

export interface AutomationTriggerPollContext extends AutomationTriggerContext {
  triggers: AutomationTriggerPollTarget[];
}

export interface AutomationTriggerPollOutput {
  results: AutomationTriggerPollResult[];
}

export interface AutomationTriggerProvider {
  isAuthorized?(authorizationId: string): Promise<boolean> | boolean;
  validate(
    context: AutomationTriggerValidateContext,
  ): Promise<AutomationTriggerValidation> | AutomationTriggerValidation;
  menu?(
    context: AutomationTriggerMenuContext,
  ): Promise<AutomationTriggerMenuPage> | AutomationTriggerMenuPage;
  poll(
    context: AutomationTriggerPollContext,
  ): Promise<AutomationTriggerPollOutput> | AutomationTriggerPollOutput;
}

export interface RegisteredAutomationTriggerContribution extends AutomationTriggerContributionDefinition {
  kind: string;
  extensionId: string;
  contributionId: string;
}

/** The automation.triggers v1 API is bound to the consuming extension by Spirit. */
export interface AutomationTriggersApi {
  register(contributionId: string, provider: AutomationTriggerProvider): () => void;
  /** Refresh the authorization state, or override the display name or icon until disposal. */
  update(contributionId: string, patch?: { name?: string; icon?: AutomationTriggerIcon }): void;
}
