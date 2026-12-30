import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const runRoot = process.env.SPIRIT_TEST_DATA_ROOT ?? tmpdir();
process.env.SPIRIT_DATA_DIR = mkdtempSync(path.join(runRoot, "workbench-data-"));
// The server client prioritizes this override over the harness's per-test data directory.
delete process.env.SPIRIT_SERVER_DATA_DIR;
