import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { product } from "@spiritagent/product";
import {
  resolveDefaultSpiritDataDir,
  resolveSpiritDataDir,
  sessionFilesDir,
  sessionTaskOutputsDir,
  sessionTranscriptPath,
} from "./data-paths.js";

for (const platform of ["darwin", "linux", "win32"] as const) {
  test(`shared data uses the product home directory on ${platform}, not application data`, () => {
    const paths = platform === "win32" ? path.win32 : path.posix;
    const home = platform === "win32" ? "C:\\Users\\fixture" : "/fixture/home";
    const env = {
      HOME: platform === "win32" ? "/must-not-use" : home,
      USERPROFILE: platform === "win32" ? home : "/must-not-use",
      APPDATA: "/unrelated/appdata",
      XDG_DATA_HOME: "/unrelated/xdg",
    };
    assert.equal(
      resolveDefaultSpiritDataDir({
        platform,
        env,
        homeDirectory: () => {
          throw new Error("Home fallback must not run");
        },
      }),
      paths.join(home, product.userDataFolderName),
    );
    assert.equal(
      resolveSpiritDataDir({ platform, env: { ...env, SPIRIT_DATA_DIR: "  /explicit/root  " } }),
      "/explicit/root",
    );
  });
}

test("an absent home fails explicitly and a host-provided home fallback is supported", () => {
  assert.throws(
    () => resolveDefaultSpiritDataDir({ env: {}, homeDirectory: () => "" }),
    /Cannot resolve the user home directory/,
  );
  assert.equal(
    resolveDefaultSpiritDataDir({
      platform: "linux",
      env: { HOME: " " },
      homeDirectory: () => "/fallback/home",
    }),
    path.posix.join("/fallback/home", product.userDataFolderName),
  );
});

test("transcripts and task outputs share a session directory under noncanonical storage roots", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  for (const root of [
    "../profile//old/../data/",
    "/profile data/./archive/../",
    "//host/share/data",
    "x./C::/../",
  ]) {
    const transcript = sessionTranscriptPath(root, id);
    assert.equal(path.dirname(transcript), sessionFilesDir(root, id));
    assert.equal(path.dirname(transcript), path.dirname(sessionTaskOutputsDir(root, id)));
    assert.equal(path.isAbsolute(transcript), path.isAbsolute(root));
    assert.equal(path.basename(transcript), "transcript.jsonl");
  }
});
