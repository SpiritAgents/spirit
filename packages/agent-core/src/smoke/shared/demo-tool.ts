import { isJsonObject } from "../../json-guards.js";
import type {
  AuthorizationDecision,
  JsonValue,
  McpStatusSnapshot,
  PermissionMemoryTarget,
  ToolExecutionOutput,
  ToolExecutor,
} from "../../ports.js";
import { createToolExecutionTextOutput } from "../../ports.js";
import { createToolDefinition, type ToolDefinition } from "../../tool-definition.js";

export interface DemoToolRequest {
  name: string;
  argumentsJson: string;
  parsedArguments: JsonValue;
}

export function demoLookupToolDefinition(): ToolDefinition[] {
  return [
    createToolDefinition(
      "demo_lookup",
      "Demo tool used to verify OpenAI-compatible tool-calling integration.",
      {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Lookup query.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    ),
  ];
}

export class DemoToolExecutor implements ToolExecutor<DemoToolRequest> {
  toolDefinitionsJson(): ToolDefinition[] {
    return demoLookupToolDefinition();
  }

  async parseCommand(_message: string): Promise<DemoToolRequest> {
    throw new Error("DemoToolExecutor.parseCommand is not implemented.");
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<DemoToolRequest> {
    return {
      name,
      argumentsJson,
      parsedArguments: JSON.parse(argumentsJson) as JsonValue,
    };
  }

  async authorize(_request: DemoToolRequest): Promise<AuthorizationDecision> {
    return { kind: "allowed" };
  }

  async rememberApproval(
    _target: PermissionMemoryTarget,
    _scope: "session" | "config",
  ): Promise<void> {}

  async execute(request: DemoToolRequest): Promise<ToolExecutionOutput> {
    if (request.name !== "demo_lookup") {
      throw new Error(`Unknown demo tool: ${request.name}`);
    }

    const query =
      isJsonObject(request.parsedArguments) && typeof request.parsedArguments.query === "string"
        ? request.parsedArguments.query
        : "unknown";

    return createToolExecutionTextOutput(
      JSON.stringify({
        query,
        result: "transport bridge ok",
      }),
    );
  }

  startMcpBackgroundRefresh(): void {}

  mcpStatusSnapshot(): McpStatusSnapshot {
    return {
      revision: 0,
      state: "idle",
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    };
  }

  async addMcpServer(_name: string, _config: JsonValue): Promise<string> {
    throw new Error("DemoToolExecutor.addMcpServer is not implemented.");
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(_name: string): Promise<never> {
    throw new Error("DemoToolExecutor.inspectMcpServer is not implemented.");
  }

  async listMcpTools(_name: string): Promise<never[]> {
    return [];
  }

  async listMcpResources(_name: string): Promise<never[]> {
    return [];
  }

  async readMcpResource(_name: string, _uri: string): Promise<JsonValue> {
    throw new Error("DemoToolExecutor.readMcpResource is not implemented.");
  }

  async listCachedMcpPrompts(_name: string): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(_name: string): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(_name: string, _prompt: string, _argsJson?: string): Promise<JsonValue> {
    throw new Error("DemoToolExecutor.getMcpPrompt is not implemented.");
  }
}
