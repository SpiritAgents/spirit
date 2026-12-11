/**
 * Public entry: thin alias over @spiritagent/extension-toolkit/scaffold.
 * The CLI entry point is cli.ts (the npm create bin).
 */

export {
  CAPABILITY_DEFINITIONS,
  INIT_CAPABILITY_IDS,
  initExtension,
  isInitCapabilityId,
  runCreateExtensionCli,
  titleFromName,
  type InitCapabilityId,
  type InitExtensionOptions,
  type InitExtensionResult,
} from "@spiritagent/extension-toolkit/scaffold";
