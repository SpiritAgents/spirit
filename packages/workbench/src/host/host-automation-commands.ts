import {
  createHostAutomationStore,
  type HostAutomationCreateInput,
  type HostAutomationDefinition,
  type HostAutomationUpdateInput,
} from "@spiritagent/automations";

import type { DesktopAutomationDetail, DesktopAutomationListItem } from "@spiritagent/api/types";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

export async function listAutomationsCommand(): Promise<DesktopAutomationListItem[]> {
  const store = createHostAutomationStore(spiritDataDir());
  return store.listSummaries();
}

export async function getAutomationCommand(
  automationId: string,
): Promise<DesktopAutomationDetail | undefined> {
  const store = createHostAutomationStore(spiritDataDir());
  const record = await store.get(automationId);
  if (!record) {
    return undefined;
  }
  return {
    definition: record.definition,
    runs: record.runs,
  };
}

export async function createAutomationCommand(
  input: HostAutomationCreateInput,
): Promise<HostAutomationDefinition> {
  const store = createHostAutomationStore(spiritDataDir());
  return store.create(input);
}

export async function updateAutomationCommand(
  automationId: string,
  patch: HostAutomationUpdateInput,
): Promise<HostAutomationDefinition> {
  const store = createHostAutomationStore(spiritDataDir());
  return store.update(automationId, patch);
}

export async function deleteAutomationCommand(automationId: string): Promise<void> {
  const store = createHostAutomationStore(spiritDataDir());
  await store.delete(automationId);
}

export async function setAutomationEnabledCommand(
  automationId: string,
  enabled: boolean,
): Promise<HostAutomationDefinition> {
  const store = createHostAutomationStore(spiritDataDir());
  return store.setEnabled(automationId, enabled);
}
