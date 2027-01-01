import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { withAcpConnection, withSignal, type AcpCommand } from "@spiritagent/acp-client";
import type {
  AuthorizationStep,
  InstallConfirmation,
  ProviderAuthorizationContext,
} from "@spiritagent/provider";
import { findCommand, signedIn } from "./cli.js";
import { installCli } from "./install.js";

export function signInLink(text: string): string | undefined {
  for (const [value] of text.replaceAll("\x1b", " ").matchAll(/https:\/\/\S+/g)) {
    if (!URL.canParse(value)) continue;
    const url = new URL(value);
    if (
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname === "accounts.google.com" &&
      url.searchParams.has("client_id") &&
      url.searchParams.has("redirect_uri")
    )
      return url.href;
  }
  return undefined;
}

async function* loginWithCode(
  command: AcpCommand,
  ctx: ProviderAuthorizationContext,
  signal: AbortSignal,
): AsyncGenerator<AuthorizationStep> {
  signal.throwIfAborted();
  const child = spawn(command.executable, ["login", "--no-browser"], {
    cwd: path.dirname(command.executable),
    env: command.env,
    windowsHide: true,
    stdio: "pipe",
  });
  let output = "";
  const url = new Promise<string>((resolve, reject) => {
    const chunk = (data: string) => {
      output += data;
      if (output.length > 65536) {
        reject(new Error("Unexpected Antigravity CLI sign-in output."));
        return;
      }
      const link = signInLink(output.slice(0, output.lastIndexOf("\n") + 1));
      if (link) resolve(link);
    };
    child.stdout.setEncoding("utf8").on("data", chunk);
    child.stderr.setEncoding("utf8").on("data", chunk);
    child.once("error", reject);
    child.once("close", () => reject(new Error("Antigravity CLI did not provide a sign-in link.")));
  });
  const exit = new AbortController();
  const finished = new Promise<boolean>((resolve) => {
    child.stdin.on("error", () => resolve(false));
    child.once("close", (code) => {
      resolve(code === 0);
      exit.abort(new Error("Antigravity sign-in ended."));
    });
  });
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    yield {
      type: "authorization-code",
      url: await withSignal(url, AbortSignal.any([signal, AbortSignal.timeout(30_000)])),
    };
    const input = AbortSignal.any([signal, exit.signal]);
    const code = (await withSignal(ctx.requestAuthorizationCode(input), input)).trim();
    if (!code || /[\r\n\0]/.test(code)) throw new Error("Invalid Antigravity authorization code.");
    child.stdin.end(code + "\n");
    if (!(await withSignal(finished, signal)))
      throw new Error("Antigravity sign-in failed. Please try again.");
  } finally {
    signal.removeEventListener("abort", stop);
    child.kill();
  }
}

export async function* authorize(
  ctx: ProviderAuthorizationContext,
): AsyncGenerator<AuthorizationStep, void, InstallConfirmation | undefined> {
  let command = await findCommand();
  let error: string | undefined;
  while (!command) {
    if (!["darwin", "linux", "win32"].includes(process.platform)) {
      throw new Error("Install Antigravity CLI and make agy available on PATH.");
    }
    const requestId = randomUUID();
    const name = "Antigravity CLI";
    const reply = yield { type: "install-required", requestId, name, command: "agy", error };
    ctx.signal.throwIfAborted();
    if (reply?.confirmInstall !== requestId) throw new Error("Installation was not confirmed.");
    yield { type: "installing", name };
    try {
      command = await installCli(ctx.signal, error !== undefined);
    } catch (cause) {
      ctx.signal.throwIfAborted();
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(600_000)]);
  if (!(await signedIn(command, signal))) {
    let remote = !ctx.loopbackAvailable;
    if (!remote) {
      yield { type: "waiting" };
      try {
        await withAcpConnection(
          command,
          { signal, cwd: path.dirname(command.executable) },
          async (conn, init) => {
            const method = init.authMethods?.find(
              (m) => m.id === "oauth-personal" && !("type" in m && m.type === "terminal"),
            );
            if (!method) {
              remote = true;
              return;
            }
            await withSignal(conn.authenticate({ methodId: method.id }), signal);
          },
        );
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            /no browser is available|no graphical display/i.test(error.message)
          )
        )
          throw error;
        remote = true;
      }
    }
    if (remote) yield* loginWithCode(command, ctx, signal);
    if (!(await signedIn(command, signal))) throw new Error("Antigravity CLI is not signed in.");
  }
  yield { type: "completed", credentials: {} };
}
