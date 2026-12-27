import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  ElicitationContentValue,
} from "@agentclientprotocol/sdk";
import type { HarnessTurnRequest, AskQuestionsAnswer } from "@spiritagent/provider";
import { withSignal } from "./connection.js";

function choices(field: ElicitationPropertySchema) {
  if (field.type === "boolean") return ["true", "false"].map((id) => ({ id, label: id }));
  if (field.type !== "string" && field.type !== "array") return;
  const items = field.type === "array" ? field.items : field;
  const titled = "anyOf" in items ? items.anyOf : "oneOf" in items ? items.oneOf : undefined;
  return (
    titled?.map((item) => ({ id: item.const, label: item.title })) ??
    ("enum" in items ? items.enum?.map((id) => ({ id, label: id })) : undefined)
  );
}

function encode(
  field: ElicitationPropertySchema,
  answer: AskQuestionsAnswer,
): ElicitationContentValue | undefined {
  const ids = answer.selectedOptionIds;
  const options = choices(field);
  if (
    ids.some((id) => !options?.some((option) => option.id === id)) ||
    new Set(ids).size !== ids.length
  )
    return;
  if (field.type === "array")
    return ids.length >= (field.minItems ?? 0) && ids.length <= (field.maxItems ?? Infinity)
      ? ids
      : undefined;
  if (ids.length > 1) return;
  if (field.type === "boolean") return ids.length === 1 ? ids[0] === "true" : undefined;
  if (options) return ids[0];
  const text = answer.customText?.trim();
  if (!text) return;
  if (field.type === "string") {
    const size = [...text].length;
    return size >= (field.minLength ?? 0) && size <= (field.maxLength ?? Infinity)
      ? text
      : undefined;
  }
  const n = Number(text);
  return Number.isFinite(n) &&
    (field.type !== "integer" || Number.isSafeInteger(n)) &&
    n >= (field.minimum ?? -Infinity) &&
    n <= (field.maximum ?? Infinity)
    ? n
    : undefined;
}

export async function elicit(
  request: Pick<HarnessTurnRequest, "askQuestions" | "signal">,
  params: CreateElicitationRequest,
  sessionId?: string,
): Promise<CreateElicitationResponse> {
  const cancel = { action: "cancel" } as const;
  if (
    !request.askQuestions ||
    !sessionId ||
    request.signal.aborted ||
    !("sessionId" in params) ||
    params.sessionId !== sessionId ||
    params.mode !== "form"
  )
    return cancel;
  const { properties = {}, required = [] } = params.requestedSchema;
  const fields = Object.entries(properties);
  if (
    !fields.length ||
    fields.length > 64 ||
    fields.some(([key]) => !key.trim() || Object.hasOwn(Object.prototype, key))
  )
    return cancel;
  // A companion free-text property is how some agents encode the Other option.
  const other = new Map<string, string>();
  for (const [key, field] of fields) {
    const sibling = key + "_other";
    const fallback = properties[sibling];
    if (
      choices(field)?.length &&
      fallback?.type === "string" &&
      !choices(fallback) &&
      !required?.includes(sibling)
    )
      other.set(key, sibling);
  }
  const hidden = new Set(other.values());
  const questions = fields
    .filter(([key]) => !hidden.has(key))
    .map(([id, field]) => {
      const options = choices(field);
      const title = field.title?.trim() || field.description?.trim() || id;
      return {
        id,
        title,
        ...(options?.length ? { options } : {}),
        ...(options && !other.has(id) ? { allowCustomText: false } : {}),
        ...(field.type === "array" ? { allowMultiple: true } : {}),
      };
    });
  try {
    const result = await withSignal(
      request.askQuestions({ title: params.message, questions }, params.toolCallId ?? undefined),
      request.signal,
    );
    if (result.status !== "answered" || request.signal.aborted) return cancel;
    const content: Record<string, ElicitationContentValue> = Object.create(null);
    for (const answer of result.answers) {
      const id = answer.questionId;
      if (!Object.hasOwn(properties, id) || hidden.has(id) || Object.hasOwn(content, id))
        return cancel;
      const sibling = other.get(id);
      const custom = sibling && answer.customText?.trim();
      if (!sibling && answer.customText?.trim() && choices(properties[id]!)) return cancel;
      if (custom && sibling) {
        const text = encode(properties[sibling]!, { ...answer, selectedOptionIds: [] });
        if (text === undefined) return cancel;
        content[sibling] = text;
        if (!answer.selectedOptionIds.length) continue;
      }
      if (!answer.selectedOptionIds.length && !answer.customText?.trim() && !required?.includes(id))
        continue;
      const value = encode(properties[id]!, answer);
      if (value === undefined) return cancel;
      content[id] = value;
    }
    if (required?.some((key) => !Object.hasOwn(content, key)) || !Object.keys(content).length)
      return cancel;
    return { action: "accept", content };
  } catch {
    return cancel;
  }
}
