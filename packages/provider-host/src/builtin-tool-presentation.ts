import {
  extractToolCardDetailFromArguments,
  resolveProviderBuiltinToolDeclaration,
  type ProviderBuiltinToolDeclaration,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

/**
 * Decorates `provider-tool` events emitted by a provider instance using the extension's declared
 * `contributes.providers[].builtinTools` metadata: attaches localized phase-aware headlines and
 * extracts live-streaming detail text from partial `argumentsJson` or parsed `input`.
 */
export async function* decorateProviderBuiltinToolStream(
  iterable: AsyncIterable<ProviderStreamEvent>,
  builtinTools: Readonly<Record<string, ProviderBuiltinToolDeclaration>> | undefined,
): AsyncIterable<ProviderStreamEvent> {
  const detailById = new Map<string, string>();
  for await (const event of iterable) {
    if (event.type !== "provider-tool") {
      yield event;
      continue;
    }

    const declaration = resolveProviderBuiltinToolDeclaration(builtinTools, event.name);
    const headlines = event.headlines ?? declaration?.headlines;
    const extractedDetail = extractToolCardDetailFromArguments(
      declaration?.detailArguments,
      event.input,
      event.argumentsJson,
    );
    if (extractedDetail) {
      detailById.set(event.id, extractedDetail);
    }
    const detail = event.detail ?? extractedDetail ?? detailById.get(event.id);
    if (detail) {
      detailById.set(event.id, detail);
    }

    yield {
      ...event,
      ...(headlines ? { headlines } : {}),
      ...(detail ? { detail } : {}),
    };
  }
}
