const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(root, relPath), "utf8"));
}

function collectPatterns(node, out = []) {
  if (!node || typeof node !== "object") {
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectPatterns(item, out);
    }
    return out;
  }
  for (const key of ["match", "begin", "end"]) {
    if (typeof node[key] === "string") {
      out.push({ key, pattern: node[key] });
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== "match" && key !== "begin" && key !== "end") {
      collectPatterns(value, out);
    }
  }
  return out;
}

describe("extension manifest and language assets", () => {
  it("declares Blood language, grammar, breakpoints, and LSP settings", () => {
    const pkg = readJson("package.json");
    assert.equal(pkg.main, "./dist/extension.js");
    assert.ok(fs.existsSync(path.join(root, pkg.main)));
    assert.ok(pkg.icon && fs.existsSync(path.join(root, pkg.icon)));
    assert.ok(pkg.galleryBanner && pkg.galleryBanner.color);
    assert.ok(fs.existsSync(path.join(root, "CHANGELOG.md")));
    assert.ok(pkg.dependencies["vscode-languageclient"]);

    const languages = pkg.contributes.languages;
    const bloodLang = languages.find((entry) => entry.id === "blood");
    assert.ok(bloodLang);
    assert.ok(bloodLang.extensions.includes(".blood"));
    assert.ok(fs.existsSync(path.join(root, bloodLang.configuration)));
    assert.ok(bloodLang.icon && bloodLang.icon.light && bloodLang.icon.dark);
    assert.ok(fs.existsSync(path.join(root, bloodLang.icon.light)));
    assert.ok(fs.existsSync(path.join(root, bloodLang.icon.dark)));

    const grammars = pkg.contributes.grammars;
    const bloodGrammar = grammars.find((entry) => entry.language === "blood");
    assert.ok(bloodGrammar);
    assert.equal(bloodGrammar.scopeName, "source.blood");
    assert.ok(fs.existsSync(path.join(root, bloodGrammar.path)));

    const breakpoints = pkg.contributes.breakpoints;
    assert.ok(breakpoints.some((entry) => entry.language === "blood"));

    const configProps = pkg.contributes.configuration.properties;
    assert.equal(configProps["blood.lsp.enabled"].default, true);
    assert.equal(configProps["blood.lsp.path"].default, "blood");
    assert.deepEqual(configProps["blood.lsp.args"].default, ["lsp"]);
    assert.equal(configProps["blood.trace.server"].default, "off");

    assert.ok(
      pkg.contributes.commands.some(
        (cmd) => cmd.command === "blood.restartServer"
      )
    );
  });

  it("has valid language-configuration.json for Blood", () => {
    const cfg = readJson("language-configuration.json");
    assert.equal(cfg.comments.lineComment, "//");
    assert.equal(cfg.comments.blockComment, undefined);
    assert.doesNotThrow(() => new RegExp(cfg.folding.markers.start));
    assert.doesNotThrow(() => new RegExp(cfg.folding.markers.end));
    assert.doesNotThrow(
      () => new RegExp(cfg.indentationRules.increaseIndentPattern)
    );
    assert.doesNotThrow(
      () => new RegExp(cfg.indentationRules.decreaseIndentPattern)
    );
    for (const rule of cfg.onEnterRules) {
      assert.doesNotThrow(() => new RegExp(rule.beforeText));
    }
  });

  it("has valid Blood TextMate grammar with compilable patterns", () => {
    const grammar = readJson("syntaxes/blood.tmLanguage.json");
    assert.equal(grammar.scopeName, "source.blood");
    const patterns = collectPatterns(grammar);
    assert.ok(patterns.length > 20);
    for (const { key, pattern } of patterns) {
      // TextMate allows backreferences in `end` referencing captures in `begin` (e.g. raw strings `r#"..."#`).
      const testPattern =
        key === "end" ? pattern.replace(/\\1/g, "#") : pattern;
      assert.doesNotThrow(
        () => new RegExp(testPattern),
        `Invalid regex in ${key}: ${pattern}`
      );
    }

    const serialized = JSON.stringify(grammar);
    for (const token of [
      "namespace",
      "struct",
      "enum",
      "trait",
      "service",
      "layer",
      "bundle",
      "needs",
      "fails",
      "provide",
      "defer",
      "errdefer",
      "linear",
      "mut",
      "move",
      "view",
    ]) {
      assert.ok(serialized.includes(token), `Missing Blood keyword: ${token}`);
    }
  });
});
