import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const runRoot = process.env.SPIRIT_TEST_DATA_ROOT ?? tmpdir();
process.env.SPIRIT_DATA_DIR = mkdtempSync(path.join(runRoot, "workbench-data-"));
