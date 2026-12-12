import {
  APPLY_PATCH_HOST_TOOL_NAME,
  parseBackgroundOptions,
  parseDelayRequest,
  throwUnknownToolError,
  toolNamesFromDefinitions,
  type ToolDefinition,
} from "@spiritagent/agent-core";
import type {
  ApplyPatchOperation,
  GrepToolOutputMode,
  HostAskQuestionsOptionSpec,
  HostAskQuestionsQuestionSpec,
  HostJsonObject,
  HostJsonValue,
  HostTodoItem,
  HostToolRequest,
} from "@spiritagent/api/tools";
import type { HostAutomationTrigger } from "@spiritagent/automations";
import {
  CREATE_AUTOMATION_TOOL_NAME,
  deriveAutomationTitle,
  parseCreateAutomationApprovalLevel,
  parseCreateAutomationTriggerInput,
} from "@spiritagent/automations/automation-host-tool";

export function parseToolCommand<QuestionSpec = HostAskQuestionsQuestionSpec>(
  message: string,
): HostToolRequest<QuestionSpec> {
  const raw = message.startsWith("/tool") ? message.slice("/tool".length).trim() : "";
  if (!raw) {
    throw new Error(
      "Usage:\n/tool shell <command>\n/tool web <url>\n/tool ls <absolute-dir>\n/tool glob <pattern>\n/tool read <path> [offset] [limit]\n/tool search <pattern>",
    );
  }

  const tokens = tokenizeCommand(raw);
  const subcommand = tokens[0];
  if (!subcommand) {
    throw new Error("Missing subcommand");
  }

  switch (subcommand) {
    case "shell": {
      const command = raw.slice("shell".length).trim();
      if (!command) {
        throw new Error("Usage: /tool shell <command>");
      }
      return {
        name: "shell",
        command,
        reason: "Manually executed by user",
      };
    }
    case "web":
      if (tokens.length < 2) {
        throw new Error("Usage: /tool web <url>");
      }
      return { name: "web_fetch", url: tokens[1]! };
    case "ls":
      if (tokens.length < 2) {
        throw new Error("Usage: /tool ls <absolute-dir>");
      }
      return { name: "ls", path: tokens[1]! };
    case "glob": {
      const pattern = raw.slice("glob".length).trim();
      if (!pattern) {
        throw new Error("Usage: /tool glob <pattern>");
      }
      return { name: "glob", pattern };
    }
    case "read": {
      if (tokens.length < 2) {
        throw new Error("Usage: /tool read <path> [offset] [limit]");
      }
      const offset = parseOptionalManualLine(tokens[2], "offset");
      const limit = parseOptionalManualLine(tokens[3], "limit");
      return {
        name: "read_file",
        path: tokens[1]!,
        ...(offset !== undefined ? { offset } : {}),
        ...(limit !== undefined ? { limit } : {}),
      };
    }
    case "search": {
      const pattern = raw.slice("search".length).trim();
      if (!pattern) {
        throw new Error("Usage: /tool search <pattern>");
      }
      return {
        name: "grep",
        pattern,
      };
    }
    default:
      throw new Error(
        `Unknown /tool subcommand: ${subcommand}\nAvailable: shell | web | ls | glob | read | search`,
      );
  }
}

export function parseFunctionCallRequest<QuestionSpec = HostAskQuestionsQuestionSpec>(
  name: string,
  argumentsJson: string,
  resolveAvailableToolDefinitions: () => readonly ToolDefinition[],
): HostToolRequest<QuestionSpec> {
  const parsed = parseJsonObject(argumentsJson);

  switch (name) {
    case "finish_task": {
      const summary = optionalStringStrict(parsed, "summary");
      return {
        name,
        ...(summary ? { summary } : {}),
      };
    }
    case "shell": {
      const background = parseBackgroundOptions(parsed.background);
      return {
        name,
        reason: requiredString(parsed, "reason"),
        command: requiredString(parsed, "command"),
        ...(background !== undefined ? { background } : {}),
      };
    }
    case "delay":
      return { name, ...parseDelayRequest(parsed) };
    case "stop_task":
      return { name, task_id: requiredString(parsed, "task_id") };
    case "web_fetch":
      return {
        name,
        url: requiredString(parsed, "url"),
      };
    case "ls":
      return {
        name,
        path: requiredString(parsed, "path"),
      };
    case "glob":
      return {
        name,
        pattern: requiredString(parsed, "pattern"),
      };
    case "read_file": {
      const offset = optionalPositiveInt(parsed, "offset");
      const limit = optionalPositiveInt(parsed, "limit");
      return {
        name,
        path: requiredString(parsed, "path"),
        ...(offset !== undefined ? { offset } : {}),
        ...(limit !== undefined ? { limit } : {}),
      };
    }
    case "grep": {
      const caseInsensitive = optionalBoolean(parsed, "-i");
      const glob = optionalStringStrict(parsed, "glob");
      const outputMode = optionalGrepOutputMode(parsed, "output_mode");
      const headLimit = optionalPositiveInt(parsed, "head_limit");
      const offset = optionalNonNegativeInt(parsed, "offset");
      const lineNumbers = optionalBoolean(parsed, "-n");
      const afterContext = optionalNonNegativeInt(parsed, "-A");
      const beforeContext = optionalNonNegativeInt(parsed, "-B");
      const contextLines = optionalNonNegativeInt(parsed, "-C");
      const fileType = optionalStringStrict(parsed, "type");
      const includeIgnored = optionalBoolean(parsed, "include_ignored");
      const multiline = optionalBoolean(parsed, "multiline");
      return {
        name,
        pattern: requiredString(parsed, "pattern"),
        ...(caseInsensitive !== undefined ? { caseInsensitive } : {}),
        ...(glob ? { glob } : {}),
        ...(outputMode !== undefined ? { outputMode } : {}),
        ...(headLimit !== undefined ? { headLimit } : {}),
        ...(offset !== undefined ? { offset } : {}),
        ...(lineNumbers !== undefined ? { lineNumbers } : {}),
        ...(afterContext !== undefined ? { afterContext } : {}),
        ...(beforeContext !== undefined ? { beforeContext } : {}),
        ...(contextLines !== undefined ? { contextLines } : {}),
        ...(fileType ? { fileType } : {}),
        ...(includeIgnored !== undefined ? { includeIgnored } : {}),
        ...(multiline !== undefined ? { multiline } : {}),
      };
    }
    case "subagent": {
      const model = optionalStringStrict(parsed, "model");
      const worktree = optionalBoolean(parsed, "worktree");
      const sessionId = optionalStringStrict(parsed, "session_id");
      const background = parseBackgroundOptions(parsed.background);
      return {
        name,
        prompt: requiredString(parsed, "prompt"),
        ...(model !== undefined ? { model } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(worktree === true ? { worktree: true } : {}),
        ...(background !== undefined ? { background } : {}),
      };
    }
    case "generate_image": {
      const size = optionalStringStrict(parsed, "size");
      const count = optionalPositiveInt(parsed, "count");
      const outputFormat = optionalStringStrict(parsed, "output_format");
      if (
        outputFormat !== undefined &&
        outputFormat !== "webp" &&
        outputFormat !== "png" &&
        outputFormat !== "jpeg"
      ) {
        throw new Error("Field output_format must be webp, png, or jpeg");
      }
      const reasoningStrength = optionalStringStrict(parsed, "reasoning_strength");
      if (
        reasoningStrength !== undefined &&
        reasoningStrength !== "low" &&
        reasoningStrength !== "high"
      ) {
        throw new Error("Field reasoning_strength must be low or high");
      }
      const responseFormat = optionalStringStrict(parsed, "response_format");
      if (
        responseFormat !== undefined &&
        responseFormat !== "b64_json" &&
        responseFormat !== "url"
      ) {
        throw new Error("Field response_format must be b64_json or url");
      }
      const referenceImages = optionalStringArrayStrict(parsed, "reference_images");
      return {
        name,
        prompt: requiredString(parsed, "prompt"),
        ...(size ? { size } : {}),
        ...(count !== undefined ? { count } : {}),
        ...(outputFormat !== undefined ? { output_format: outputFormat } : {}),
        ...(reasoningStrength !== undefined ? { reasoning_strength: reasoningStrength } : {}),
        ...(responseFormat !== undefined ? { response_format: responseFormat } : {}),
        ...(referenceImages.length > 0 ? { reference_images: referenceImages } : {}),
      };
    }
    case "generate_video": {
      const duration = optionalPositiveInt(parsed, "duration");
      const aspectRatio = optionalStringStrict(parsed, "aspect_ratio");
      const resolution = optionalStringStrict(parsed, "resolution");
      return {
        name,
        prompt: requiredString(parsed, "prompt"),
        ...(duration !== undefined ? { duration } : {}),
        ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
      };
    }
    case "ask_questions":
      return parseAskQuestionsRequest(parsed) as HostToolRequest<QuestionSpec>;
    case "create_file":
      return {
        name,
        path: requiredString(parsed, "path"),
        content: requiredString(parsed, "content"),
      };
    case "create_plan":
      return {
        name,
        plan_name: requiredString(parsed, "name"),
        content: requiredString(parsed, "content"),
      };
    case CREATE_AUTOMATION_TOOL_NAME: {
      const overview = requiredString(parsed, "overview");
      const explicitTitle = optionalStringStrict(parsed, "title");
      return {
        name: CREATE_AUTOMATION_TOOL_NAME,
        title: deriveAutomationTitle(overview, explicitTitle),
        overview,
        trigger: parseCreateAutomationTriggerInput(parsed) as HostAutomationTrigger,
        approval_level: parseCreateAutomationApprovalLevel(parsed.approval_level),
      };
    }
    case "edit_file":
      return {
        name,
        path: requiredString(parsed, "path"),
        old_text: requiredString(parsed, "old_text"),
        new_text: requiredString(parsed, "new_text"),
      };
    case "delete_file":
      return {
        name,
        path: requiredString(parsed, "path"),
      };
    case APPLY_PATCH_HOST_TOOL_NAME:
      return {
        name: APPLY_PATCH_HOST_TOOL_NAME,
        operation: parseApplyPatchOperation(parsed),
      };
    case "dream_list":
      return {
        name,
        include_deleted: optionalBoolean(parsed, "include_deleted") ?? false,
        include_expired: optionalBoolean(parsed, "include_expired") ?? false,
      };
    case "dream_read":
      return {
        name,
        id: requiredString(parsed, "id"),
      };
    case "dream_record": {
      const details = optionalStringStrict(parsed, "details");
      return {
        name,
        title: requiredString(parsed, "title"),
        summary: requiredString(parsed, "summary"),
        ...(details ? { details } : {}),
        tags: optionalStringArrayStrict(parsed, "tags"),
      };
    }
    case "dream_update": {
      const title = optionalStringStrict(parsed, "title");
      const summary = optionalStringStrict(parsed, "summary");
      const details = optionalStringStrict(parsed, "details");
      const tags = optionalStringArrayPatch(parsed, "tags");
      return {
        name,
        id: requiredString(parsed, "id"),
        ...(title ? { title } : {}),
        ...(summary ? { summary } : {}),
        ...(details ? { details } : {}),
        ...(tags !== undefined ? { tags } : {}),
      };
    }
    case "dream_delete":
      return {
        name,
        id: requiredString(parsed, "id"),
        reason: requiredString(parsed, "reason"),
      };
    case "todo_list":
      return {
        name,
        include_completed: optionalBoolean(parsed, "include_completed") ?? true,
      };
    case "todo_write":
      return {
        name,
        todos: parseTodoWriteItems(parsed),
      };
    default:
      throwUnknownToolError(name, toolNamesFromDefinitions(resolveAvailableToolDefinitions()));
  }
}

export function parseTodoWriteItems(parsed: HostJsonObject): HostTodoItem[] {
  const rawItems = parsed.todos;
  if (!Array.isArray(rawItems)) {
    throw new Error("todos must be an array.");
  }
  return rawItems.map((entry, index) => {
    if (!isJsonObject(entry)) {
      throw new Error(`todos[${index}] must be an object.`);
    }
    const statusRaw = requiredString(entry, "status");
    if (statusRaw !== "pending" && statusRaw !== "in_progress" && statusRaw !== "completed") {
      throw new Error(`todos[${index}].status is invalid: ${statusRaw}`);
    }
    const idRaw = entry.id;
    const id = typeof idRaw === "string" && idRaw.trim().length > 0 ? idRaw.trim() : undefined;
    return {
      ...(id ? { id } : {}),
      title: requiredString(entry, "title"),
      status: statusRaw,
    };
  });
}

export function parseApplyPatchOperation(parsed: HostJsonObject): ApplyPatchOperation {
  const operationRaw = parsed.operation;
  if (typeof operationRaw !== "object" || operationRaw === null || Array.isArray(operationRaw)) {
    throw new Error("apply_patch requires an operation object");
  }

  const operation = operationRaw as HostJsonObject;
  const type = requiredString(operation, "type");
  if (type !== "create_file" && type !== "update_file" && type !== "delete_file") {
    throw new Error(`apply_patch operation.type is invalid: ${type}`);
  }

  const targetPath = requiredString(operation, "path");
  const diff = optionalStringStrict(operation, "diff");
  return {
    type,
    path: targetPath,
    ...(diff !== undefined ? { diff } : {}),
  };
}

export function parseAskQuestionsRequest(
  obj: HostJsonObject,
): HostToolRequest<HostAskQuestionsQuestionSpec> {
  const questionsValue = obj.questions;
  if (!Array.isArray(questionsValue) || questionsValue.length === 0) {
    throw new Error("ask_questions requires at least one question");
  }

  const questions = questionsValue.map((item, index) => parseQuestion(item, index));
  validateQuestions(questions);

  const title = optionalString(obj, "title");
  return {
    name: "ask_questions",
    ...(title ? { title } : {}),
    questions,
  };
}

export function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let buffer = "";
  let inQuotes = false;

  for (const character of input) {
    if (character === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (/\s/u.test(character) && !inQuotes) {
      if (buffer.length > 0) {
        tokens.push(buffer);
        buffer = "";
      }
      continue;
    }
    buffer += character;
  }

  if (buffer.length > 0) {
    tokens.push(buffer);
  }

  return tokens;
}

function parseJsonObject(argumentsJson: string): HostJsonObject {
  if (argumentsJson.trim().length === 0) {
    return {};
  }
  const parsed = JSON.parse(argumentsJson) as HostJsonValue;
  if (!isJsonObject(parsed)) {
    throw new Error("Tool arguments must be an object.");
  }
  return parsed;
}

function requiredString(obj: HostJsonObject, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Field ${key} must be a non-empty string.`);
  }
  return value.trim();
}

function optionalString(obj: HostJsonObject, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalStringStrict(obj: HostJsonObject, key: string): string | undefined {
  if (!(key in obj) || obj[key] === null) {
    return undefined;
  }
  const value = obj[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalPositiveInt(obj: HostJsonObject, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Field ${key} must be an integer`);
  }
  const n = Math.trunc(value);
  if (n < 1) {
    throw new Error(`Field ${key} must be >= 1`);
  }
  return n;
}

function optionalBoolean(obj: HostJsonObject, key: string): boolean | undefined {
  const value = obj[key];
  return typeof value === "boolean" ? value : undefined;
}

function optionalNonNegativeInt(obj: HostJsonObject, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Field ${key} must be an integer`);
  }
  const n = Math.trunc(value);
  if (n < 0) {
    throw new Error(`Field ${key} must be >= 0`);
  }
  return n;
}

function optionalGrepOutputMode(obj: HostJsonObject, key: string): GrepToolOutputMode | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (value === "content" || value === "files_with_matches" || value === "count_matches") {
    return value;
  }
  throw new Error(`Field ${key} must be one of: content, files_with_matches, count_matches`);
}

function optionalStringArrayStrict(obj: HostJsonObject, key: string): string[] {
  if (!(key in obj) || obj[key] === null) {
    return [];
  }
  const value = obj[key];
  if (!Array.isArray(value)) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new Error(`${key}[${index}] must be a non-empty string`);
    }
    return item.trim();
  });
}

function optionalStringArrayPatch(obj: HostJsonObject, key: string): string[] | undefined {
  if (!(key in obj) || obj[key] === null) {
    return undefined;
  }
  return optionalStringArrayStrict(obj, key);
}

function parseQuestion(value: HostJsonValue, index: number): HostAskQuestionsQuestionSpec {
  if (!isJsonObject(value)) {
    throw new Error(`questions[${index}] must be an object.`);
  }

  const optionsValue = value.options;
  const options = Array.isArray(optionsValue)
    ? optionsValue.map((option, optionIndex) => {
        if (!isJsonObject(option)) {
          throw new Error(`questions[${index}].options[${optionIndex}] must be an object.`);
        }
        const summary = optionalString(option, "summary");
        const parsedOption: HostAskQuestionsOptionSpec = {
          id: requiredString(option, "id"),
          label: requiredString(option, "label"),
        };
        if (summary) {
          parsedOption.summary = summary;
        }
        return parsedOption;
      })
    : [];

  return {
    id: requiredString(value, "id"),
    title: requiredString(value, "title"),
    allowMultiple: optionalBoolean(value, "allowMultiple") ?? false,
    options,
  };
}

function validateQuestions(questions: HostAskQuestionsQuestionSpec[]): void {
  const seenIds = new Set<string>();
  for (const question of questions) {
    const id = question.id.trim();
    if (!id) {
      throw new Error("ask_questions question id must not be empty");
    }
    if (seenIds.has(id)) {
      throw new Error(`ask_questions question id must be unique: ${id}`);
    }
    seenIds.add(id);
    if (!question.title.trim()) {
      throw new Error(`ask_questions question title must not be empty: ${id}`);
    }

    const seenOptionIds = new Set<string>();
    for (const option of question.options) {
      const optionId = option.id.trim();
      if (!optionId) {
        throw new Error(`ask_questions option id must not be empty: ${id}`);
      }
      if (seenOptionIds.has(optionId)) {
        throw new Error(`ask_questions option id must be unique: ${id}/${optionId}`);
      }
      seenOptionIds.add(optionId);
      if (!option.label.trim()) {
        throw new Error(`ask_questions option label must not be empty: ${id}`);
      }
    }
  }
}

function isJsonObject(value: HostJsonValue): value is HostJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalManualLine(value: string | undefined, label: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label} is invalid: ${value}`);
  }
  return parsed;
}
