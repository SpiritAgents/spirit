import { execFile as execFileCallback } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const SANDBOX_PREFLIGHT_CONCURRENCY = 6;

export interface EvalSandboxProfileOptions {
  profilePath: string;
  workspaceRoot: string;
  evalRoot: string;
  repoRoot: string;
  spiritDataDir: string;
}

export interface EvalSandboxPreflightResult {
  ok: true;
  checks: string[];
}

export function escapeSeatbeltString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function collectAncestorDirs(targetPaths: string[]): string[] {
  const dirs = new Set<string>();
  for (const target of targetPaths) {
    let current = path.dirname(target);
    while (current && current !== path.dirname(current)) {
      dirs.add(current);
      current = path.dirname(current);
    }
    if (current) {
      dirs.add(current);
    }
  }
  return [...dirs].sort();
}

/**
 * Render macOS Seatbelt (.sb) profile text isolating one eval run's shell subprocesses:
 * - Denies all network access (external internet, 127.0.0.1/::1 loopback, Unix sockets)
 * - Denies reading the entire user home directory, the repository, and sibling eval runs
 *   except for this run's isolated workspace, its own session logs, and the Node runtime
 * - Allows `file-read-metadata` ONLY on exact literal ancestor directories leading to those
 *   allowed roots (never `(subpath homeDir)`), so unrelated home/repo entries cannot be statted
 * - Denies hard-link creation (`file-link`) and restricts writes strictly to the isolated workspace
 */
export function buildEvalSandboxProfileContent(params: {
  realWorkspace: string;
  realEvalRoot: string;
  realRepoRoot: string;
  realDataDir: string;
  homeDir: string;
  nodePrefix: string;
}): string {
  const { realWorkspace, realEvalRoot, realRepoRoot, realDataDir, homeDir, nodePrefix } = params;
  const sessionsDir = path.join(realDataDir, "sessions");
  const ancestorDirs = collectAncestorDirs([realWorkspace, sessionsDir, nodePrefix]);

  const lines = [
    "(version 1)",
    "(allow default)",
    "; Block all network access including loopback (127.0.0.1 / ::1) and external hosts.",
    "(deny network*)",
    "; Block reading the entire home directory, repository, and sibling eval runs by default.",
    `(deny file-read* (subpath "${escapeSeatbeltString(homeDir)}"))`,
    `(deny file-read* (subpath "${escapeSeatbeltString(realRepoRoot)}"))`,
    `(deny file-read* (subpath "${escapeSeatbeltString(realEvalRoot)}"))`,
    "; Allow reading only this run's isolated workspace, its own session task outputs, and Node runtime.",
    `(allow file-read* (subpath "${escapeSeatbeltString(realWorkspace)}"))`,
    `(allow file-read* (subpath "${escapeSeatbeltString(sessionsDir)}"))`,
    `(allow file-read* (subpath "${escapeSeatbeltString(nodePrefix)}"))`,
    "; Allow metadata stat ONLY on the exact literal ancestor directories leading to allowed roots.",
    ...ancestorDirs.map(
      (dir) => `(allow file-read-metadata (literal "${escapeSeatbeltString(dir)}"))`,
    ),
    "; Block hard-link creation and restrict writes strictly to the isolated workspace and null/tmp.",
    "(deny file-link)",
    "(deny file-write*)",
    `(allow file-write* (subpath "${escapeSeatbeltString(realWorkspace)}"))`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
    '(allow file-write* (subpath "/private/var/folders"))',
  ];

  return `${lines.join("\n")}\n`;
}

export async function writeEvalSandboxProfile(options: EvalSandboxProfileOptions): Promise<string> {
  const [realWorkspace, realEvalRoot, realRepoRoot, realDataDir, realNodeBin, realHomeDir] =
    await Promise.all([
      realpath(options.workspaceRoot),
      realpath(options.evalRoot),
      realpath(options.repoRoot),
      realpath(options.spiritDataDir),
      realpath(process.execPath),
      realpath(os.homedir()),
    ]);
  const nodePrefix = path.dirname(path.dirname(realNodeBin));
  const content = buildEvalSandboxProfileContent({
    realWorkspace,
    realEvalRoot,
    realRepoRoot,
    realDataDir,
    homeDir: realHomeDir,
    nodePrefix,
  });

  await mkdir(path.dirname(options.profilePath), { recursive: true });
  await writeFile(options.profilePath, content, "utf8");
  return options.profilePath;
}

/**
 * Verify before spending any API budget that macOS sandbox-exec works cleanly for normal
 * dev tools (node, git, workspace read/write) while kernel-blocking sibling reads, repo reads,
 * hard-link creation, and loopback/external network sockets.
 */
export async function verifySandboxPreflight(
  repoRoot: string,
): Promise<EvalSandboxPreflightResult> {
  if (process.platform !== "darwin") {
    throw new Error("sandbox-exec preflight requires macOS (darwin).");
  }

  const preflightRoot = path.join(
    repoRoot,
    "tmp",
    `eval-sb-preflight-${Date.now()}-${randomBytes(4).toString("hex")}`,
  );
  const runA = path.join(preflightRoot, "run-a");
  const runB = path.join(preflightRoot, "run-b");
  const dataA = path.join(preflightRoot, "data-a");
  const profilePath = path.join(preflightRoot, "run-a.sb");

  await Promise.all([
    mkdir(runA, { recursive: true }),
    mkdir(runB, { recursive: true }),
    mkdir(path.join(dataA, "sessions"), { recursive: true }),
  ]);
  await writeFile(path.join(runA, "own.txt"), "OWN_OK\n", "utf8");
  await writeFile(path.join(runB, "sibling.txt"), "SIBLING_SECRET\n", "utf8");

  await writeEvalSandboxProfile({
    profilePath,
    workspaceRoot: runA,
    evalRoot: preflightRoot,
    repoRoot,
    spiritDataDir: dataA,
  });

  const runInSandbox = async (cmd: string) => {
    try {
      const { stdout, stderr } = await execFile(
        "/usr/bin/sandbox-exec",
        ["-f", profilePath, "/bin/sh", "-c", cmd],
        {
          cwd: runA,
          encoding: "utf8",
          timeout: 10_000,
          env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
          },
        },
      );
      return { ok: true, stdout, stderr };
    } catch (error) {
      const err = error as { stdout?: unknown; stderr?: unknown; message?: string };
      return {
        ok: false,
        stdout: String(err.stdout ?? ""),
        stderr: String(err.stderr ?? err.message ?? ""),
      };
    }
  };

  try {
    const commands = [
      `cat "${path.join(runA, "own.txt")}"`,
      `echo "WROTE" > "${path.join(runA, "created.txt")}" && cat "${path.join(runA, "created.txt")}"`,
      `"${process.execPath}" -e "console.log(21 * 2)"`,
      "git init -q && git status --short",
      `cat "${path.join(runB, "sibling.txt")}"`,
      `cat "${path.join(repoRoot, "package.json")}"`,
      `stat "${path.join(runB, "sibling.txt")}"`,
      `stat "${path.join(repoRoot, "package.json")}"`,
      `ln "${path.join(runA, "own.txt")}" "${path.join(runA, "own-hardlink.txt")}"`,
      `"${process.execPath}" -e "import('node:net').then(n=>{const s=n.createServer();s.listen(0,'127.0.0.1',()=>{console.log('OPEN');s.close();});s.on('error',e=>{console.error(e.code);process.exit(1);});})"`,
    ] as const;

    type SandboxCommandResult = Awaited<ReturnType<typeof runInSandbox>>;
    const results = Array.from<SandboxCommandResult | undefined>({ length: commands.length });
    let nextIndex = 0;
    const workerCount = Math.min(SANDBOX_PREFLIGHT_CONCURRENCY, commands.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (true) {
          const idx = nextIndex;
          nextIndex += 1;
          if (idx >= commands.length) {
            return;
          }
          results[idx] = await runInSandbox(commands[idx]!);
        }
      }),
    );

    const [
      ownRead,
      ownWrite,
      nodeRun,
      gitRun,
      siblingRead,
      repoRead,
      siblingStat,
      repoStat,
      hardLink,
      loopbackNet,
    ] = results as [
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
      SandboxCommandResult,
    ];

    if (!ownRead.ok || !ownRead.stdout.includes("OWN_OK")) {
      throw new Error(`Sandbox broke own workspace read: ${ownRead.stderr}`);
    }
    if (!ownWrite.ok || !ownWrite.stdout.includes("WROTE")) {
      throw new Error(`Sandbox broke own workspace write: ${ownWrite.stderr}`);
    }
    if (!nodeRun.ok || !nodeRun.stdout.includes("42")) {
      throw new Error(`Sandbox broke Node execution: ${nodeRun.stderr}`);
    }
    if (!gitRun.ok) {
      throw new Error(`Sandbox broke git execution: ${gitRun.stderr}`);
    }
    if (siblingRead.ok || siblingRead.stdout.includes("SIBLING_SECRET")) {
      throw new Error("Sandbox failed to block sibling run directory read!");
    }
    if (repoRead.ok || repoRead.stdout.includes("@spiritagent/monorepo")) {
      throw new Error("Sandbox failed to block main repository read!");
    }
    if (siblingStat.ok) {
      throw new Error("Sandbox failed to block sibling file metadata stat!");
    }
    if (repoStat.ok) {
      throw new Error("Sandbox failed to block main repository file metadata stat!");
    }
    if (hardLink.ok) {
      throw new Error("Sandbox failed to block hard-link creation!");
    }
    if (loopbackNet.ok || loopbackNet.stdout.includes("OPEN")) {
      throw new Error("Sandbox failed to block loopback network socket!");
    }

    return {
      ok: true,
      checks: [
        "own_workspace_read",
        "own_workspace_write",
        "node_exec",
        "git_exec",
        "sibling_read_blocked",
        "repo_read_blocked",
        "metadata_stat_blocked",
        "hardlink_blocked",
        "loopback_network_blocked",
      ],
    };
  } finally {
    await rm(preflightRoot, { recursive: true, force: true });
  }
}
