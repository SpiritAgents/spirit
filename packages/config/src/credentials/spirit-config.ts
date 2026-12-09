import { join } from "node:path";

export { loadSpiritConfig } from "../config.js";

const CONFIG_FILE_NAME = "config.json";

export function configFilePath(spiritDataDir: string): string {
  return join(spiritDataDir, CONFIG_FILE_NAME);
}
