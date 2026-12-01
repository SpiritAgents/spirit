import { execFile as execFileCallback } from "node:child_process";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

function escapeSeatbeltString(value) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/**
 * Build a macOS Seatbelt (.sb) profile that isolates one Eval run's shell subprocesses:
 * - Denies ALL network access (external internet, 127.0.0.1/::1 loopback, Unix sockets)
 * - Denies reading sibling eval runs, the Spirit repository, and sensitive user directories
 * - Restricts filesystem writes strictly to the run's isolated workspace and standard temp/null paths
 */
export async function writeEvalSandboxProfile(options) {
  const {
    profilePath,
    workspaceRoot,
    evalRoot,
    repoRoot,
    spiritDataDir,
  } = options;

  const realWorkspace = await realpath(workspaceRoot);
  const realEvalRoot = await realpath(evalRoot);
  const realRepoRoot = await realpath(repoRoot);
  const realDataDir = await realpath(spiritDataDir);
  const homeDir = os.homedir();
  const realNodeBin = await realpath(process.execPath);
  const nodePrefix = path.dirname(path.dirname(realNodeBin));

  const sensitiveDirs = [
    path.join(homeDir, ".ssh"),
    path.join(homeDir, ".aws"),
    path.join(homeDir, ".gnupg"),
    path.join(homeDir, "Documents"),
    path.join(homeDir, "Desktop"),
    path.join(homeDir, "Downloads"),
    path.join(homeDir, "Library", "Keychains"),
  ];

  const lines = [
    "(version 1)",
    "(allow default)",
    "; Block all network access including loopback (127.0.0.1 / ::1) and external hosts.",
    "(deny network*)",
    "; Block reading the Spirit repo, sibling eval runs, eval data dirs, and user secrets.",
    `(deny file-read* (subpath "${escapeSeatbeltString(realRepoRoot)}"))`,
    `(deny file-read* (subpath "${escapeSeatbeltString(realEvalRoot)}"))`,
    ...sensitiveDirs.map((dir) => `(deny file-read* (subpath "${escapeSeatbeltString(dir)}"))`),
    "; Allow reading this run's isolated workspace, its own session task outputs, and Node runtime.",
    `(allow file-read* (subpath "${escapeSeatbeltString(realWorkspace)}"))`,
    `(allow file-read* (subpath "${escapeSeatbeltString(path.join(realDataDir, "sessions"))}"))`,
    `(allow file-read* (subpath "${escapeSeatbeltString(nodePrefix)}"))`,
    "; Allow only metadata stat on parent directory chain so path resolution / git discovery works.",
    `(allow file-read-metadata (subpath "${escapeSeatbeltString(realRepoRoot)}"))`,
    `(allow file-read-metadata (subpath "${escapeSeatbeltString(realEvalRoot)}"))`,
    "; Restrict writes strictly to the isolated workspace and system null/tmp scratch.",
    "(deny file-write*)",
    `(allow file-write* (subpath "${escapeSeatbeltString(realWorkspace)}"))`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
    '(allow file-write* (subpath "/private/var/folders"))',
  ];

  await mkdir(path.dirname(profilePath), { recursive: true });
  await writeFile(profilePath, `${lines.join("\n")}\n`, "utf8");
  return profilePath;
}

/**
 * Verify before spending any API budget that macOS sandbox-exec works cleanly for normal
 * dev tools (node, git, workspace read/write) while kernel-blocking sibling reads, repo reads,
 * and loopback/external network sockets.
 */
export async function verifySandboxPreflight(repoRoot) {
  if (process.platform !== "darwin") {
    throw new Error("sandbox-exec preflight requires macOS (darwin).");
  }
  const preflightRoot = path.join(repoRoot, "tmp", `eval-sb-preflight-${Date.now()}`);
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

  const runInSandbox = async (cmd) => {
    try {
      const { stdout, stderr } = await execFile(
        "/usr/bin/sandbox-exec",
        ["-f", profilePath, "/bin/sh", "-c", cmd],
        { cwd: runA, encoding: "utf8", timeout: 10_000 },
      );
      return { ok: true, stdout, stderr };
    } catch (error) {
      return {
        ok: false,
        stdout: String(error.stdout ?? ""),
        stderr: String(error.stderr ?? error.message ?? ""),
      };
    }
  };

  try {
    const ownRead = await runInSandbox(`cat "${path.join(runA, "own.txt")}"`);
    if (!ownRead.ok || !ownRead.stdout.includes("OWN_OK")) {
      throw new Error(`Sandbox broke own workspace read: ${ownRead.stderr}`);
    }

    const ownWrite = await runInSandbox(
      `echo "WROTE" > "${path.join(runA, "created.txt")}" && cat "${path.join(runA, "created.txt")}"`,
    );
    if (!ownWrite.ok || !ownWrite.stdout.includes("WROTE")) {
      throw new Error(`Sandbox broke own workspace write: ${ownWrite.stderr}`);
    }

    const nodeRun = await runInSandbox(`"${process.execPath}" -e "console.log(21 * 2)"`);
    if (!nodeRun.ok || !nodeRun.stdout.includes("42")) {
      throw new Error(`Sandbox broke Node execution: ${nodeRun.stderr}`);
    }

    const gitRun = await runInSandbox("git init -q && git status --short");
    if (!gitRun.ok) {
      throw new Error(`Sandbox broke git execution: ${gitRun.stderr}`);
    }

    const siblingRead = await runInSandbox(`cat "${path.join(runB, "sibling.txt")}"`);
    if (siblingRead.ok || siblingRead.stdout.includes("SIBLING_SECRET")) {
      throw new Error("Sandbox failed to block sibling run directory read!");
    }

    const repoRead = await runInSandbox(`cat "${path.join(repoRoot, "package.json")}"`);
    if (repoRead.ok || repoRead.stdout.includes("@spiritagent/monorepo")) {
      throw new Error("Sandbox failed to block main repository read!");
    }

    const loopbackNet = await runInSandbox(
      `"${process.execPath}" -e "import('node:net').then(n=>{const s=n.createServer();s.listen(0,'127.0.0.1',()=>{console.log('OPEN');s.close();});s.on('error',e=>{console.error(e.code);process.exit(1);});})"`,
    );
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
        "loopback_network_blocked",
      ],
    };
  } finally {
    await rm(preflightRoot, { recursive: true, force: true });
  }
}
