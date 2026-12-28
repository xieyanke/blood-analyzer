import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const DEFAULT_SERVER_COMMAND = "blood";
export const DEFAULT_SERVER_ARGS: readonly string[] = ["lsp"];

export interface ResolveOptions {
  pathEnv?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  existsSync?: (candidate: string) => boolean;
}

export interface ServerCommandResolution {
  /** Value handed to `spawn`; keeps the semantics of `resolveServerCommand`. */
  command: string;
  /** Absolute path of the executable when one was located. */
  resolvedPath?: string;
  /** False when no executable was found on PATH, in `~/.blood/bin`, or at the configured path. */
  found: boolean;
}

/**
 * Expands a leading `~/` or `~\` prefix to the given home directory.
 */
export function expandHome(filePath: string, homeDir: string): string {
  if (filePath === "~") {
    return homeDir;
  }
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(homeDir, filePath.slice(2));
  }
  return filePath;
}

/**
 * Resolves the `blood` executable used to launch `blood lsp` and reports
 * whether an executable was actually located.
 * Falls back to `~/.blood/bin/blood` when using the default command and it is
 * not present on PATH (common when VS Code is launched from a GUI dock).
 */
export function resolveServerCommandDetailed(
  configuredPath: string | undefined,
  options: ResolveOptions = {}
): ServerCommandResolution {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;

  const trimmed = configuredPath?.trim() ?? "";
  if (trimmed.length > 0 && trimmed !== DEFAULT_SERVER_COMMAND) {
    const command = expandHome(trimmed, homeDir);
    return existsSync(command)
      ? { command, resolvedPath: command, found: true }
      : { command, found: false };
  }

  const exeName = platform === "win32" ? "blood.exe" : DEFAULT_SERVER_COMMAND;
  const delimiter = platform === "win32" ? ";" : ":";
  const pathDirs = pathEnv.split(delimiter).filter((dir) => dir.length > 0);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, exeName);
    if (existsSync(candidate)) {
      return { command: DEFAULT_SERVER_COMMAND, resolvedPath: candidate, found: true };
    }
  }

  const fallback = path.join(homeDir, ".blood", "bin", exeName);
  if (homeDir.length > 0 && existsSync(fallback)) {
    return { command: fallback, resolvedPath: fallback, found: true };
  }

  return { command: DEFAULT_SERVER_COMMAND, found: false };
}

/**
 * Resolves the `blood` executable used to launch `blood lsp`.
 * Falls back to `~/.blood/bin/blood` when using the default command and it is
 * not present on PATH (common when VS Code is launched from a GUI dock).
 */
export function resolveServerCommand(
  configuredPath: string | undefined,
  options: ResolveOptions = {}
): string {
  return resolveServerCommandDetailed(configuredPath, options).command;
}

/**
 * Returns normalized CLI arguments for launching the Blood language server.
 */
export function normalizeServerArgs(rawArgs: unknown): string[] {
  if (Array.isArray(rawArgs) && rawArgs.every((arg) => typeof arg === "string")) {
    return [...rawArgs];
  }
  return [...DEFAULT_SERVER_ARGS];
}

/**
 * Returns true when an error indicates the server executable could not be found.
 * `vscode-languageclient` rejects with a string when spawning fails
 * (e.g. `Launching server using command blood failed. Error: spawn blood ENOENT`),
 * so plain strings are inspected as well.
 */
export function isMissingCommandError(err: unknown): boolean {
  if (typeof err === "string") {
    return err.includes("ENOENT");
  }
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  if (code === "ENOENT") {
    return true;
  }
  const message = (err as { message?: unknown }).message;
  return typeof message === "string" && message.includes("ENOENT");
}
