import {
  choices,
  selectOption,
  withAcpSession,
  type AcpCommand,
  type AcpSession,
} from "@spiritagent/acp-client";
import { normalizeEffortToken, type EffortToken, type ModelProfile } from "@spiritagent/provider";
import path from "node:path";

export function requireSystemPrompt(capabilities: AcpSession["capabilities"]) {
  const { _meta: metadata } = capabilities;
  const meta = metadata?.antigravity as { systemPrompt?: { append?: boolean } } | undefined;
  if (meta?.systemPrompt?.append !== true)
    throw new Error(
      "Update Antigravity CLI to a version that supports appending Spirit system instructions.",
    );
}

export function models(session: AcpSession): ModelProfile[] {
  const { configOptions, capabilities } = session;
  const model = selectOption(configOptions, "model");
  const available = choices(configOptions, "model");
  if (!model || !available.length)
    throw new Error("Antigravity CLI returned no models. Check your account and CLI version.");
  // agy also returns the individual wire model IDs. Match only variants belonging to the
  // exact advertised base ID, without mutating the account's default model during discovery.
  const variants =
    (session as { models?: { availableModels?: Array<{ modelId: string }> } }).models
      ?.availableModels ?? [];
  return available.map(({ name, value, description }) => {
    const levels =
      model.currentValue === value
        ? choices(configOptions, "thought_level").map((o) => o.value)
        : variants
            .filter((o) => o.modelId.startsWith(value + "-"))
            .map((o) => o.modelId.slice(value.length + 1));
    const efforts = Array.from(
      new Set(levels.map(normalizeEffortToken).filter((v): v is EffortToken => !!v)),
    );
    const current =
      model.currentValue === value
        ? normalizeEffortToken(selectOption(configOptions, "thought_level")?.currentValue)
        : undefined;
    return {
      name: value,
      displayName: name,
      ...(description ? { description } : {}),
      capabilities: [
        "languageModel",
        ...(capabilities.promptCapabilities?.image ? ["image" as const] : []),
        ...(capabilities.promptCapabilities?.audio ? ["audio" as const] : []),
      ],
      ...(efforts.length
        ? {
            effort: {
              values: efforts,
              ...(current && efforts.includes(current) ? { default: current } : {}),
            },
          }
        : {}),
    };
  });
}

export function catalog(command: AcpCommand, signal: AbortSignal) {
  // Discovery must not open a user workspace or inherit an arbitrary current directory.
  return withAcpSession(
    command,
    { cwd: path.dirname(command.executable), signal },
    async (_conn, session) => {
      requireSystemPrompt(session.capabilities);
      return models(session);
    },
  );
}
