const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveServerCommand } = require("../out/config");

function hasBloodBinary(cmd) {
  if (path.isAbsolute(cmd)) {
    return fs.existsSync(cmd);
  }
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const exe = process.platform === "win32" ? `${cmd}.exe` : cmd;
  return dirs.some((dir) => fs.existsSync(path.join(dir, exe)));
}

class LspSession {
  constructor(command, args, cwd) {
    this.proc = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.notifications = [];

    this.proc.stdout.on("data", (chunk) => this.#onData(chunk));
    this.proc.on("exit", (code) => {
      for (const { reject } of this.pending.values()) {
        reject(new Error(`blood lsp exited early with code ${code}`));
      }
      this.pending.clear();
    });
  }

  #onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const headerEnd = this.buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        break;
      }
      const header = this.buf.subarray(0, headerEnd).toString("utf8");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        break;
      }
      const length = Number.parseInt(match[1], 10);
      if (this.buf.length < headerEnd + 4 + length) {
        break;
      }
      const body = this.buf
        .subarray(headerEnd + 4, headerEnd + 4 + length)
        .toString("utf8");
      this.buf = this.buf.subarray(headerEnd + 4 + length);

      const message = JSON.parse(body);
      if (message.method && message.id === undefined) {
        this.notifications.push(message);
      } else if (message.id !== undefined && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) {
          entry.reject(new Error(JSON.stringify(message.error)));
        } else {
          entry.resolve(message.result);
        }
      }
    }
  }

  send(payload) {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin.write(body);
  }

  request(method, params, timeoutMs = 10000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async waitForNotification(method, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.notifications.find((n) => n.method === method);
      if (found) {
        return found;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for notification: ${method}`);
  }

  async close() {
    await this.request("shutdown", null);
    this.notify("exit", null);
    await new Promise((resolve) => {
      this.proc.once("exit", resolve);
      setTimeout(() => {
        this.proc.kill();
        resolve();
      }, 1000);
    });
  }
}

const bloodCommand = resolveServerCommand("blood");

describe("blood lsp integration", { skip: !hasBloodBinary(bloodCommand) }, () => {
  it("supports folding, hover, definition, document symbols, workspace symbols, and diagnostics", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vscode-blood-test-"));
    const srcDir = path.join(tmpDir, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "package.blood"), 'Package { name: "demo" }\n');

    const pointPath = path.join(srcDir, "point.blood");
    const pointSrc = [
      "namespace demo",
      "/// A 2D point.",
      "@derive(Copy)",
      "pub struct Point {",
      "    x: i64,",
      "    y: i64,",
      "}",
      "pub fn add_points(a: Point, b: Point) -> Point {",
      "    Point { x: a.x + b.x, y: a.y + b.y }",
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(pointPath, pointSrc);

    const appPath = path.join(srcDir, "app.blood");
    const appSrc = [
      "namespace demo",
      "pub fn compute() -> i64 {",
      "    let p = add_points(Point { x: 1, y: 2 }, Point { x: 3, y: 4 })",
      "    p.x",
      "}",
      "pub fn broken() -> i64 {",
      '    "oops"',
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(appPath, appSrc);

    const appUri = `file://${appPath}`;
    const pointUri = `file://${pointPath}`;
    const session = new LspSession(bloodCommand, ["lsp"], tmpDir);

    try {
      const init = await session.request("initialize", {
        processId: process.pid,
        rootUri: `file://${tmpDir}`,
        capabilities: {
          textDocument: {
            hover: { contentFormat: ["markdown", "plaintext"] },
            definition: { linkSupport: true },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            foldingRange: { lineFoldingOnly: true },
          },
          workspace: { symbol: {} },
        },
      });

      assert.equal(init.capabilities.hoverProvider, true);
      assert.equal(init.capabilities.definitionProvider, true);
      assert.equal(init.capabilities.documentSymbolProvider, true);
      assert.equal(init.capabilities.workspaceSymbolProvider, true);
      assert.equal(init.capabilities.foldingRangeProvider, true);

      session.notify("initialized", {});
      session.notify("textDocument/didOpen", {
        textDocument: {
          uri: appUri,
          languageId: "blood",
          version: 1,
          text: appSrc,
        },
      });

      const diag = await session.waitForNotification(
        "textDocument/publishDiagnostics"
      );
      assert.equal(diag.params.uri, appUri);
      assert.ok(diag.params.diagnostics.length > 0);
      assert.equal(diag.params.diagnostics[0].code, "type_mismatch");

      const folding = await session.request("textDocument/foldingRange", {
        textDocument: { uri: appUri },
      });
      assert.ok(Array.isArray(folding) && folding.length >= 2);

      const symbols = await session.request("textDocument/documentSymbol", {
        textDocument: { uri: appUri },
      });
      assert.ok(symbols.some((sym) => sym.name === "compute"));
      assert.ok(symbols.some((sym) => sym.name === "broken"));

      const hover = await session.request("textDocument/hover", {
        textDocument: { uri: appUri },
        position: { line: 2, character: 14 },
      });
      assert.ok(hover && hover.contents.value.includes("add_points"));

      const def = await session.request("textDocument/definition", {
        textDocument: { uri: appUri },
        position: { line: 2, character: 14 },
      });
      assert.equal(def.uri, pointUri);
      assert.equal(def.range.start.line, 7);

      const wsSymbols = await session.request("workspace/symbol", {
        query: "Point",
      });
      assert.ok(wsSymbols.some((sym) => sym.name === "demo.Point"));
    } finally {
      await session.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
