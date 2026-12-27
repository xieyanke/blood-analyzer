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
 * Resolves the `blood` executable used to launch `blood lsp`.
 * Falls back to `~/.blood/bin/blood` when using the default command and it is
 * not present on PATH (common when VS Code is launched from a GUI dock).
 */
export function resolveServerCommand(
  configuredPath: string | undefined,
  options: ResolveOptions = {}
): string {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;

  const trimmed = configuredPath?.trim() ?? "";
  if (trimmed.length > 0 && trimmed !== DEFAULT_SERVER_COMMAND) {
    return expandHome(trimmed, homeDir);
  }

  const exeName = platform === "win32" ? "blood.exe" : DEFAULT_SERVER_COMMAND;
  const delimiter = platform === "win32" ? ";" : ":";
  const pathDirs = pathEnv.split(delimiter).filter((dir) => dir.length > 0);
  for (const dir of pathDirs) {
    if (existsSync(path.join(dir, exeName))) {
      return DEFAULT_SERVER_COMMAND;
    }
  }

  const fallback = path.join(homeDir, ".blood", "bin", exeName);
  if (homeDir.length > 0 && existsSync(fallback)) {
    return fallback;
  }

  return DEFAULT_SERVER_COMMAND;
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
 */
export function isMissingCommandError(err: unknown): boolean {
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
