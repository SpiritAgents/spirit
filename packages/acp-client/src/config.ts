import type {
  ClientSideConnection,
  SessionConfigOption,
  SessionConfigSelectOption,
} from "@agentclientprotocol/sdk";
import type { EffectiveModelKnobs } from "@spiritagent/provider";
import { withSignal, type AcpSession } from "./connection.js";

export function selectOption(options: AcpSession["configOptions"], category: string) {
  return options?.find(
    (opt): opt is SessionConfigOption & { type: "select" } =>
      opt.type === "select" && opt.category === category,
  );
}

export function choices(
  options: AcpSession["configOptions"],
  category: string,
): SessionConfigSelectOption[] {
  return (selectOption(options, category)?.options ?? []).flatMap((option) =>
    "group" in option ? option.options : [option],
  );
}

/** A model change replaces the option list. Never send an effort inferred from the previous model. */
export async function configure(
  conn: ClientSideConnection,
  session: AcpSession,
  model: string,
  knobs: EffectiveModelKnobs,
  signal: AbortSignal,
): Promise<void> {
  const settings = [
    ["model", model],
    ["thought_level", knobs.effort],
    ["mode", knobs.mode],
  ] as const;
  for (const [category, value] of settings) {
    if (value === undefined) continue;
    const option = selectOption(session.configOptions, category);
    if (!option || !choices(session.configOptions, category).some((c) => c.value === value)) {
      throw new Error(`Unsupported ACP ${category}: ${value}.`);
    }
    if (option.currentValue === value) continue;
    const updated = await withSignal(
      conn.setSessionConfigOption({ sessionId: session.sessionId, configId: option.id, value }),
      signal,
    );
    session.configOptions = updated.configOptions;
    if (selectOption(updated.configOptions, category)?.currentValue !== value) {
      throw new Error(`The agent rejected the requested ${category}.`);
    }
  }
}
