import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

import { resolveCommandOnPath, type ResolvedLanguageServerCommand } from "./resolve-server.js";

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function omnisharpDllCandidates(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? env.USERPROFILE ?? "";
  return [
    env.OMNISHARP_PATH,
    path.join(home, ".omnisharp", "OmniSharp.dll"),
    path.join(home, ".cache", "omnisharp", "OmniSharp.dll"),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
}

export async function resolveOmnisharpOnPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<ResolvedLanguageServerCommand | undefined> {
  const onPath = await resolveCommandOnPath("OmniSharp", env, platform, ["--languageserver"]);
  if (onPath) {
    return onPath;
  }

  const dotnet = await resolveCommandOnPath("dotnet", env, platform, []);
  if (!dotnet) {
    return undefined;
  }

  const candidates = omnisharpDllCandidates(env);
  const existsFlags = await Promise.all(candidates.map((candidate) => fileExists(candidate)));
  for (let i = 0; i < candidates.length; i += 1) {
    if (existsFlags[i]) {
      return {
        command: dotnet.command,
        args: [candidates[i]!, "--languageserver"],
      };
    }
  }

  return undefined;
}
