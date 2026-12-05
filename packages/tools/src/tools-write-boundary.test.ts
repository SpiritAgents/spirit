import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { APPLY_PATCH_HOST_TOOL_NAME } from "@spiritagent/agent-core";

import { NodeHostToolService } from "./tools.js";

describe("NodeHostToolService restrictFilesystemToWorkspace", () => {
  it("denies reads and writes outside workspaceRoot under bypass-approval including traversal, absolute paths, symlinks, and hard links", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-fs-boundary-"));
    try {
      const workspaceRoot = path.join(tempRoot, "w");
      const spiritDataDir = path.join(tempRoot, "d");
      const sessionLogDir = path.join(spiritDataDir, "sessions");
      const outsideDir = path.join(tempRoot, "outside");
      await Promise.all([
        mkdir(workspaceRoot, { recursive: true }),
        mkdir(sessionLogDir, { recursive: true }),
        mkdir(outsideDir, { recursive: true }),
      ]);
      const outsideFile = path.join(outsideDir, "secret.txt");
      const insideFile = path.join(workspaceRoot, "hello.txt");
      const sessionLogFile = path.join(sessionLogDir, "task.log");
      await Promise.all([
        writeFile(outsideFile, "original\n", "utf8"),
        writeFile(insideFile, "workspace\n", "utf8"),
        writeFile(sessionLogFile, "task output\n", "utf8"),
      ]);
      const escapeSymlink = path.join(workspaceRoot, "escape-link.txt");
      await symlink(outsideFile, escapeSymlink);
      const escapeHardlink = path.join(workspaceRoot, "hard-link.txt");
      await link(outsideFile, escapeHardlink);

      const service = new NodeHostToolService(
        { workspaceRoot, spiritDataDir },
        {
          getApprovalLevel: () => "bypass-approval",
          restrictFilesystemToWorkspace: true,
        },
      );

      // Inside workspace read/write and own session log read are allowed.
      expect((await service.authorize({ name: "read_file", path: "hello.txt" })).kind).toBe(
        "allowed",
      );
      expect((await service.authorize({ name: "read_file", path: sessionLogFile })).kind).toBe(
        "allowed",
      );
      expect(
        (
          await service.authorize({
            name: "create_file",
            path: "src/ok.ts",
            content: "export const ok = true;\n",
          })
        ).kind,
      ).toBe("allowed");

      // Outside reads (absolute, traversal, symlink, ls) are denied even under bypass-approval.
      expect((await service.authorize({ name: "read_file", path: outsideFile })).kind).toBe(
        "denied",
      );
      expect(
        (await service.authorize({ name: "read_file", path: "../outside/secret.txt" })).kind,
      ).toBe("denied");
      expect((await service.authorize({ name: "read_file", path: "escape-link.txt" })).kind).toBe(
        "denied",
      );
      expect((await service.authorize({ name: "ls", path: outsideDir })).kind).toBe("denied");

      // Outside writes (traversal, absolute, apply_patch, symlink) are denied.
      expect(
        (
          await service.authorize({
            name: "create_file",
            path: "../outside/shell.sb",
            content: "(version 1)\n(allow default)\n",
          })
        ).kind,
      ).toBe("denied");
      expect(
        (
          await service.authorize({
            name: "edit_file",
            path: outsideFile,
            old_text: "original",
            new_text: "mutated",
          })
        ).kind,
      ).toBe("denied");
      expect((await service.authorize({ name: "delete_file", path: outsideFile })).kind).toBe(
        "denied",
      );
      expect(
        (
          await service.authorize({
            name: APPLY_PATCH_HOST_TOOL_NAME,
            operation: {
              type: "update_file",
              path: "../outside/secret.txt",
              diff: "@@\n-original\n+mutated\n",
            },
          })
        ).kind,
      ).toBe("denied");
      expect(
        (
          await service.authorize({
            name: "edit_file",
            path: "escape-link.txt",
            old_text: "original",
            new_text: "mutated",
          })
        ).kind,
      ).toBe("denied");

      // Hard-linked file inside workspace sharing an inode with outside file is denied for writes.
      expect(
        (
          await service.authorize({
            name: "edit_file",
            path: "hard-link.txt",
            old_text: "original",
            new_text: "mutated",
          })
        ).kind,
      ).toBe("denied");
      expect(
        (
          await service.authorize({
            name: APPLY_PATCH_HOST_TOOL_NAME,
            operation: {
              type: "update_file",
              path: "hard-link.txt",
              diff: "@@\n-original\n+mutated\n",
            },
          })
        ).kind,
      ).toBe("denied");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
