import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  generateProduct,
  productInputs,
  repoRoot,
} from "../../packages/product/scripts/generate.mjs";

async function writeSettings(directory, name) {
  const skill = "fixture-" + name;
  const skillsDir = path.join(directory, "skills", skill);
  await mkdir(skillsDir, { recursive: true });
  await writeFile(
    path.join(skillsDir, "SKILL.md"),
    `---\nname: ${skill}\ndescription: Controlled fixture\n---\nFixture instructions\n`,
  );
  await writeFile(path.join(directory, "AGENTS.md"), name);
  if (name === "generic") return;
  const server = name === "shared" ? "shared" : "user";
  await writeFile(
    path.join(directory, "mcp.json"),
    JSON.stringify({
      servers: { [server]: { transport: { type: "stdio", command: name } } },
    }),
  );
  await writeFile(
    path.join(directory, "hooks.json"),
    JSON.stringify({
      version: 1,
      hooks: { preToolUse: [{ command: name }] },
    }),
  );
  await writeFile(
    path.join(directory, "tasks.json"),
    JSON.stringify({
      schemaVersion: 1,
      tasks: [{ label: name, type: "shell", command: name }],
    }),
  );
}

function worker(artifact, fixture, sessionId, dataDir) {
  const home = path.join(fixture, "home");
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(fixture, "appdata"),
    XDG_DATA_HOME: path.join(fixture, "xdg"),
    TMPDIR: fixture,
    TEMP: fixture,
    TMP: fixture,
    NODE_OPTIONS: "",
    SPIRIT_PRODUCT_QUALITY: "not-a-runtime-setting",
  };
  for (const name of [
    "SPIRIT_DATA_DIR",
    "SPIRIT_SERVER_DATA_DIR",
    "SPIRIT_SERVER_URL",
    "SPIRIT_SERVER_TOKEN",
  ])
    delete env[name];
  const child = fork(
    fileURLToPath(new URL("./acceptance-worker.mjs", import.meta.url)),
    [artifact, fixture, sessionId, dataDir],
    {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env,
      cwd: path.join(fixture, "workspace"),
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const messages = [];
  const waiters = [];
  let failure;
  child.on("message", (message) => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(message);
    else messages.push(message);
  });
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => {
      failure = new Error(`Product worker exited (${code ?? signal}): ${output}`);
      for (const waiter of waiters.splice(0)) waiter.reject(failure);
      resolve({ code, signal });
    }),
  );
  return {
    child,
    next() {
      if (messages.length) return Promise.resolve(messages.shift());
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    async close() {
      if (child.connected) child.send({ type: "close" });
      const timer = setTimeout(() => child.kill("SIGTERM"), 5000);
      try {
        return await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

for (const changedManifest of [false, true]) {
  test(
    `${changedManifest ? "changed" : "repository"} manifest drives isolated users and shared workspace consumers`,
    { timeout: 30000 },
    async () => {
      const fixture = await mkdtemp(path.join(tmpdir(), "product-"));
      const workers = [];
      let exits;
      try {
        for (const input of productInputs) {
          const destination = path.join(fixture, input);
          await mkdir(path.dirname(destination), { recursive: true });
          await cp(path.join(repoRoot, input), destination);
        }
        const manifest = JSON.parse(await readFile(path.join(fixture, "product.json"), "utf8"));
        if (changedManifest)
          Object.assign(manifest, {
            name: "Example Workspace",
            websiteOrigin: "http://localhost:43121",
            downloadOrigin: "http://127.0.0.1:43122",
            workspaceDataFolderName: ".workspace-fixture",
            qualities: {
              stable: { userDataFolderName: ".user-stable", urlProtocol: "example-stable" },
              dev: { userDataFolderName: ".user-dev", urlProtocol: "example-dev" },
            },
          });
        await writeFile(path.join(fixture, "product.json"), JSON.stringify(manifest));
        await writeFile(path.join(fixture, "package.json"), '{"type":"module"}');
        const qualities = ["stable", "dev"];
        for (const quality of qualities) {
          await generateProduct({ root: fixture, quality, outDir: path.join(fixture, quality) });
        }
        const builtInIndexDir = path.join(fixture, "built-in", manifest.workspaceDataFolderName);
        await mkdir(builtInIndexDir, { recursive: true });
        await writeFile(
          path.join(builtInIndexDir, "marketplace.json"),
          JSON.stringify({
            schemaVersion: 1,
            name: "built-in",
            displayName: "Built-in",
            extensions: [],
          }),
        );
        const home = path.join(fixture, "home");
        await writeSettings(path.join(home, ".agents"), "generic");
        await writeSettings(
          path.join(fixture, "workspace", manifest.workspaceDataFolderName),
          "shared",
        );
        // Reuse the same session ID so that sharing either the database or files causes a collision.
        const sessionId = randomUUID();
        const ready = [];
        for (const quality of qualities) {
          const dataDir = path.join(home, manifest.qualities[quality].userDataFolderName);
          await writeSettings(dataDir, quality);
          const instance = worker(
            path.join(fixture, quality, "index.js"),
            fixture,
            sessionId,
            dataDir,
          );
          workers.push(instance);
          const status = await instance.next();
          assert.equal(status.quality, quality);
          ready.push(status);
        }
        const [stable, dev] = ready;
        assert.notEqual(stable.buildId, dev.buildId);
        workers[0].child.send({ type: "peer", peer: dev });
        workers[1].child.send({ type: "peer", peer: stable });
        for (const result of await Promise.all(workers.map((instance) => instance.next()))) {
          assert.equal(result, "verified");
        }
      } finally {
        exits = await Promise.all(workers.map((instance) => instance.close()));
        await rm(fixture, { recursive: true, force: true });
      }
      for (const exit of exits) assert.deepEqual(exit, { code: 0, signal: null });
    },
  );
}
