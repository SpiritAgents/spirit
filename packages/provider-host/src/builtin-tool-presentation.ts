import {
  extractToolCardDetailFromArguments,
  resolveProviderBuiltinToolDeclaration,
  type HarnessTool,
  type ProviderBuiltinToolDeclaration,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

export function harnessToolPresentation(
  tool: HarnessTool,
  builtinTools: Readonly<Record<string, ProviderBuiltinToolDeclaration>> | undefined,
) {
  const { operation } = tool;
  if (operation.kind !== "external" || !operation.builtinTool) return undefined;
  const declaration = resolveProviderBuiltinToolDeclaration(builtinTools, operation.builtinTool);
  if (!declaration) return undefined;
  const detail =
    extractToolCardDetailFromArguments(["detail"], operation) ??
    extractToolCardDetailFromArguments(declaration.detailArguments, tool.input);
  return { headlines: declaration.headlines, ...(detail ? { detail } : {}) };
}

interface ToolDetailCacheEntry {
  detail: string | undefined;
  lastArgsJson: string | undefined;
}

/**
 * Decorates `provider-tool` events emitted by a provider instance using the extension's declared
 * `contributes.providers[].builtinTools` metadata: attaches localized phase-aware headlines and
 * extracts live-streaming detail text from partial `argumentsJson` or parsed `input`.
 */
export async function* decorateProviderBuiltinToolStream(
  iterable: AsyncIterable<ProviderStreamEvent>,
  builtinTools: Readonly<Record<string, ProviderBuiltinToolDeclaration>> | undefined,
): AsyncIterable<ProviderStreamEvent> {
  const declarationByName = new Map<string, ProviderBuiltinToolDeclaration | undefined>();
  const stateById = new Map<string, ToolDetailCacheEntry>();

  for await (const event of iterable) {
    if (event.type !== "provider-tool") {
      yield event;
      continue;
    }

    let declaration: ProviderBuiltinToolDeclaration | undefined;
    if (builtinTools) {
      if (declarationByName.has(event.name)) {
        declaration = declarationByName.get(event.name);
      } else {
        declaration = resolveProviderBuiltinToolDeclaration(builtinTools, event.name);
        declarationByName.set(event.name, declaration);
      }
    }

    const headlines = event.headlines ?? declaration?.headlines;
    let entry = stateById.get(event.id);
    if (!entry) {
      entry = { detail: undefined, lastArgsJson: undefined };
      stateById.set(event.id, entry);
    }

    let extractedDetail: string | undefined;
    const detailPaths = declaration?.detailArguments;
    if (!event.detail && detailPaths && detailPaths.length > 0) {
      const hasInput = event.input !== undefined && event.input !== null;
      const argsJson = event.argumentsJson;

      if (!hasInput && argsJson === undefined) {
        extractedDetail = undefined;
      } else if (!hasInput && argsJson === entry.lastArgsJson) {
        extractedDetail = entry.detail;
      } else {
        extractedDetail = extractToolCardDetailFromArguments(detailPaths, event.input, argsJson);
        entry.lastArgsJson = hasInput ? undefined : argsJson;
      }
    } else if (event.detail) {
      entry.lastArgsJson = undefined;
    }

    if (extractedDetail) {
      entry.detail = extractedDetail;
    }
    const detail = event.detail ?? extractedDetail ?? entry.detail;
    if (detail) {
      entry.detail = detail;
    }

    if (
      (headlines === undefined || headlines === event.headlines) &&
      (detail === undefined || detail === event.detail)
    ) {
      yield event;
      continue;
    }

    yield {
      ...event,
      ...(headlines ? { headlines } : {}),
      ...(detail ? { detail } : {}),
    };
  }
}
