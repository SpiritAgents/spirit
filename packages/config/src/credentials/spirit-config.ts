import { join } from "node:path";

import { SpiritConfigSchemaError } from "../config.js";

export { SpiritConfigSchemaError };
export { loadSpiritConfig, saveSpiritConfig } from "../config.js";
export { resolveSpiritDataDir } from "../data-paths.js";

const CONFIG_FILE_NAME = "config.json";

export function configFilePath(spiritDataDir: string): string {
  return join(spiritDataDir, CONFIG_FILE_NAME);
}
