import {
  BedrockClient,
  ListFoundationModelsCommand,
  type FoundationModelSummary,
} from "@aws-sdk/client-bedrock";
import { fromIni } from "@aws-sdk/credential-providers";

import {
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
import {
  asRecord,
  readCatalogArrayField,
  readFiniteNumber,
  readNonEmptyString,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

import type { BedrockAwsCredentialProvider } from "./auth-cache.js";
import type { BedrockAuthMode } from "./endpoints.js";

function isDeprecatedBedrockModel(summary: FoundationModelSummary): boolean {
  const status = summary.modelLifecycle?.status?.trim().toLowerCase();
  return status === "deprecated" || status === "legacy";
}

function isConversationalTextModel(summary: FoundationModelSummary): boolean {
  const outputModalities = summary.outputModalities ?? [];
  if (!outputModalities.includes("TEXT")) {
    return false;
  }
  if (isDeprecatedBedrockModel(summary)) {
    return false;
  }
  return typeof summary.modelId === "string" && summary.modelId.trim().length > 0;
}

export function parseBedrockFoundationModelSummaries(
  summaries: readonly FoundationModelSummary[],
): ModelProfile[] {
  const profiles: ModelProfile[] = [];
  const seen = new Set<string>();

  for (const summary of summaries) {
    if (!asRecord(summary) || !isConversationalTextModel(summary)) {
      continue;
    }

    const id = readNonEmptyString(summary.modelId);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const displayName = readNonEmptyString(summary.modelName) ?? id;
    const description = readNonEmptyString(summary.providerName);
    const inputModalities: readonly string[] = summary.inputModalities ?? [];
    const capabilities: ModelCapability[] = ["languageModel"];
    if (inputModalities.includes("IMAGE")) {
      capabilities.push("image");
    }
    if (inputModalities.includes("VIDEO")) {
      capabilities.push("video");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      displayName: known?.displayName ?? displayName,
      ...(description ? { description } : {}),
      capabilities: mergedCapabilities,
    });
  }

  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ListBedrockCatalogOptions {
  authMode: BedrockAuthMode;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  awsProfile?: string;
  credentialProvider?: BedrockAwsCredentialProvider;
  signal: AbortSignal;
}

export async function listBedrockFoundationModels(
  options: ListBedrockCatalogOptions,
): Promise<ModelProfile[]> {
  if (options.authMode === "bearer") {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message:
        "Bearer token authentication cannot list Amazon Bedrock models. Add model IDs manually or use IAM / AWS Profile credentials.",
    });
  }

  let credentials:
    | { accessKeyId: string; secretAccessKey: string; sessionToken?: string }
    | BedrockAwsCredentialProvider
    | ReturnType<typeof fromIni>;

  if (options.authMode === "profile") {
    credentials =
      options.credentialProvider ??
      fromIni(options.awsProfile ? { profile: options.awsProfile } : {});
  } else {
    const accessKeyId = options.accessKeyId?.trim();
    const secretAccessKey = options.secretAccessKey?.trim();
    if (!accessKeyId || !secretAccessKey) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Amazon Bedrock IAM authentication requires Access Key ID and Secret Access Key.",
      });
    }
    credentials = {
      accessKeyId,
      secretAccessKey,
      ...(options.sessionToken?.trim() ? { sessionToken: options.sessionToken.trim() } : {}),
    };
  }

  const client = new BedrockClient({
    region: options.region,
    credentials,
  });

  try {
    const response = await client.send(
      new ListFoundationModelsCommand({
        byOutputModality: "TEXT",
      }),
      { abortSignal: options.signal },
    );
    const summaries = readCatalogArrayField(
      response,
      "modelSummaries",
      "Amazon Bedrock catalog response",
      { allowOmittedWhenKeysIn: ["$metadata"] },
    );
    return parseBedrockFoundationModelSummaries(summaries as readonly FoundationModelSummary[]);
  } catch (error) {
    if (error instanceof ProviderContractError) {
      throw error;
    }
    const metadata = asRecord(asRecord(error)?.$metadata);
    const status = readFiniteNumber(metadata?.httpStatusCode);
    const isAuth = status === 401 || status === 403;
    throw new ProviderContractError(
      {
        kind: options.signal.aborted
          ? "aborted"
          : isAuth
            ? "auth"
            : status !== undefined && status >= 500
              ? "server"
              : "network",
        retryable: !options.signal.aborted && !isAuth,
        message: error instanceof Error ? error.message : String(error),
        ...(status !== undefined ? { detail: { status } } : {}),
      },
      { cause: error },
    );
  } finally {
    client.destroy();
  }
}
