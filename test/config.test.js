const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  DEFAULT_SERVER_ARGS,
  DEFAULT_SERVER_COMMAND,
  expandHome,
  isMissingCommandError,
  normalizeServerArgs,
  resolveServerCommand,
  resolveServerCommandDetailed,
} = require("../out/config");

describe("config helpers", () => {
  it("expands leading tilde paths", () => {
    assert.equal(expandHome("~", "/Users/dev"), "/Users/dev");
    assert.equal(
      expandHome("~/.blood/bin/blood", "/Users/dev"),
      path.join("/Users/dev", ".blood/bin/blood")
    );
    assert.equal(expandHome("/usr/local/bin/blood", "/Users/dev"), "/usr/local/bin/blood");
  });

  it("keeps explicit non-default command path", () => {
    const resolved = resolveServerCommand("~/custom/blood", {
      homeDir: "/Users/dev",
      pathEnv: "",
      existsSync: () => false,
    });
    assert.equal(resolved, path.join("/Users/dev", "custom/blood"));
  });

  it("returns default command when found on PATH", () => {
    const resolved = resolveServerCommand(undefined, {
      homeDir: "/Users/dev",
      pathEnv: "/usr/bin:/opt/homebrew/bin",
      platform: "darwin",
      existsSync: (candidate) => candidate === "/opt/homebrew/bin/blood",
    });
    assert.equal(resolved, DEFAULT_SERVER_COMMAND);
  });

  it("falls back to ~/.blood/bin/blood when missing from PATH", () => {
    const fallback = path.join("/Users/dev", ".blood", "bin", "blood");
    const resolved = resolveServerCommand("blood", {
      homeDir: "/Users/dev",
      pathEnv: "/usr/bin:/bin",
      platform: "darwin",
      existsSync: (candidate) => candidate === fallback,
    });
    assert.equal(resolved, fallback);
  });

  it("returns default command on windows fallback when blood.exe exists", () => {
    const fallback = path.join("C:\\Users\\dev", ".blood", "bin", "blood.exe");
    const resolved = resolveServerCommand("", {
      homeDir: "C:\\Users\\dev",
      pathEnv: "C:\\Windows\\System32",
      platform: "win32",
      existsSync: (candidate) => candidate === fallback,
    });
    assert.equal(resolved, fallback);
  });

  it("normalizes server args defensively", () => {
    assert.deepEqual(normalizeServerArgs(undefined), DEFAULT_SERVER_ARGS);
    assert.deepEqual(normalizeServerArgs(["lsp", "--all-errors"]), [
      "lsp",
      "--all-errors",
    ]);
    assert.deepEqual(normalizeServerArgs(["lsp", 123]), DEFAULT_SERVER_ARGS);
  });

  it("detects ENOENT errors", () => {
    assert.equal(isMissingCommandError({ code: "ENOENT" }), true);
    assert.equal(isMissingCommandError(new Error("spawn blood ENOENT")), true);
    assert.equal(isMissingCommandError(new Error("other failure")), false);
    assert.equal(isMissingCommandError(null), false);
  });

  it("detects the string rejection thrown by vscode-languageclient", () => {
    assert.equal(
      isMissingCommandError(
        "Launching server using command blood failed. Error: spawn blood ENOENT"
      ),
      true
    );
    assert.equal(
      isMissingCommandError("Launching server using command blood failed."),
      false
    );
    assert.equal(isMissingCommandError(undefined), false);
    assert.equal(isMissingCommandError(42), false);
  });

  it("reports a command found on PATH", () => {
    assert.deepEqual(
      resolveServerCommandDetailed(undefined, {
        homeDir: "/Users/dev",
        pathEnv: "/usr/bin:/opt/homebrew/bin",
        platform: "darwin",
        existsSync: (candidate) => candidate === "/opt/homebrew/bin/blood",
      }),
      {
        command: DEFAULT_SERVER_COMMAND,
        resolvedPath: "/opt/homebrew/bin/blood",
        found: true,
      }
    );
  });

  it("reports the ~/.blood/bin fallback as found", () => {
    const fallback = path.join("/Users/dev", ".blood", "bin", "blood");
    assert.deepEqual(
      resolveServerCommandDetailed(undefined, {
        homeDir: "/Users/dev",
        pathEnv: "/usr/bin",
        platform: "darwin",
        existsSync: (candidate) => candidate === fallback,
      }),
      { command: fallback, resolvedPath: fallback, found: true }
    );
  });

  it("reports missing when nothing can be located", () => {
    assert.deepEqual(
      resolveServerCommandDetailed("blood", {
        homeDir: "/Users/dev",
        pathEnv: "/usr/bin:/bin",
        platform: "darwin",
        existsSync: () => false,
      }),
      { command: DEFAULT_SERVER_COMMAND, found: false }
    );
  });

  it("verifies explicit command paths", () => {
    const explicit = path.join("/Users/dev", "custom/blood");
    assert.deepEqual(
      resolveServerCommandDetailed("~/custom/blood", {
        homeDir: "/Users/dev",
        pathEnv: "",
        existsSync: (candidate) => candidate === explicit,
      }),
      { command: explicit, resolvedPath: explicit, found: true }
    );

    assert.deepEqual(
      resolveServerCommandDetailed("~/custom/blood", {
        homeDir: "/Users/dev",
        pathEnv: "",
        existsSync: () => false,
      }),
      { command: explicit, found: false }
    );
  });
});
