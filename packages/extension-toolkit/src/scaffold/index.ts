export { initExtension } from "./init.js";
export type { InitExtensionOptions, InitExtensionResult } from "./init.js";
export { runCreateExtensionCli } from "./run-cli.js";
export {
  CAPABILITY_DEFINITIONS,
  INIT_CAPABILITY_IDS,
  isInitCapabilityId,
  titleFromName,
  type CapabilityDefinition,
  type InitCapabilityId,
} from "./capabilities.js";
export { parseCapabilitiesFlag, promptForInitOptions, type PartialInitOptions } from "./prompts.js";
