import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterEach, beforeEach, test } from "vitest";

const require = createRequire(import.meta.url);
const appBuilderRequire = createRequire(require.resolve("app-builder-lib/package.json"));
const { FileMatcher } = appBuilderRequire("app-builder-lib/out/fileMatcher");
const { computeFileSets } = appBuilderRequire("app-builder-lib/out/util/appFileCopier");
const appBuilderTar = appBuilderRequire("tar");
const appBuilderTarPkg = appBuilderRequire("tar/package.json");
const asar = require("@electron/asar");

let fixtureRoot;

beforeEach(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), "spirit-packaging-minimatch-"));
  await mkdir(join(fixtureRoot, "app", "dist-electron", "electron"), { recursive: true });
  await mkdir(join(fixtureRoot, "app", "target", "debug"), { recursive: true });
  await writeFile(join(fixtureRoot, "app", "package.json"), '{"name":"fixture"}\n');
  await writeFile(join(fixtureRoot, "app", "dist-electron", "electron", "main.js"), "export {};\n");
  await writeFile(join(fixtureRoot, "app", "target", "debug", "ignored"), "excluded\n");
});

afterEach(async () => {
  await rm(fixtureRoot, { recursive: true, force: true });
});

test("Minimatch 11 supports app-builder FileMatcher file enumeration", async () => {
  const appRoot = join(fixtureRoot, "app");
  const matcher = new FileMatcher(appRoot, join(fixtureRoot, "out"), (value) => value, [
    "package.json",
    "dist-electron/**/*",
    "!**/target/**/*",
  ]);
  const fileSets = await computeFileSets(
    [matcher],
    undefined,
    { info: { areNodeModulesHandledExternally: true } },
    false,
  );
  const files = fileSets
    .flatMap((fileSet) => fileSet.files)
    .map((file) => relative(appRoot, file).replace(/\\/g, "/"));

  assert.deepEqual(files.sort(), ["dist-electron/electron/main.js", "package.json"]);
});

test("Minimatch 11 supports ASAR package creation and extraction", async () => {
  await mkdir(join(fixtureRoot, "app", "nested"), { recursive: true });
  await writeFile(join(fixtureRoot, "app", "nested", "message.txt"), "minimatch-11-smoke\n");
  const output = join(fixtureRoot, "app.asar");

  await asar.createPackage(join(fixtureRoot, "app"), output);

  assert.equal(asar.extractFile(output, "nested/message.txt").toString(), "minimatch-11-smoke\n");
});

test("tar 8 supports app-builder archive create and extract round-trips", async () => {
  assert.ok(
    appBuilderTarPkg.version.startsWith("8."),
    `expected tar 8.x, got ${appBuilderTarPkg.version}`,
  );

  const appRoot = join(fixtureRoot, "app");
  const archivePath = join(fixtureRoot, "app.tar");
  const extractDir = join(fixtureRoot, "extracted");
  await mkdir(extractDir, { recursive: true });

  await appBuilderTar.create(
    {
      file: archivePath,
      portable: true,
      cwd: appRoot,
      prefix: "spirit-app",
    },
    ["."],
  );

  await appBuilderTar.extract({
    file: archivePath,
    cwd: extractDir,
    strip: 1,
  });

  const extractedMain = await readFile(
    join(extractDir, "dist-electron", "electron", "main.js"),
    "utf8",
  );
  assert.equal(extractedMain, "export {};\n");
});
