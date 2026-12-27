import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  BLOOD_ATTRIBUTE_ITEMS,
  BLOOD_LANGUAGE_ITEMS,
  LanguageItem,
  findAttributeStart,
} from "./languageItems";
import {
  SymbolEntry,
  SymbolIndex,
  SymbolKindTag,
  extractDotPrefix,
  findSkillDir,
  getLineContext,
  parseMapJson,
  parseSigFile,
} from "./sigIndex";
import { getLocalBindings, parseBloodSource } from "./sourceParser";

const COMPLETION_CONFIG_SECTION = "blood.completion";
const MAP_TIMEOUT_MS = 15000;
const MAP_MAX_BUFFER_BYTES = 20 * 1024 * 1024;
const REFRESH_DEBOUNCE_MS = 400;
const EXCLUDE_GLOB =
  "{**/node_modules/**,**/.git/**,**/out/**,**/dist/**,**/.blood/**}";

function toCompletionItemKind(
  kind: SymbolKindTag,
  isInstance: boolean
): vscode.CompletionItemKind {
  switch (kind) {
    case "namespace":
    case "bundle":
      return vscode.CompletionItemKind.Module;
    case "fn":
      return isInstance
        ? vscode.CompletionItemKind.Method
        : vscode.CompletionItemKind.Function;
    case "struct":
    case "union":
      return vscode.CompletionItemKind.Struct;
    case "enum":
      return vscode.CompletionItemKind.Enum;
    case "enumMember":
      return vscode.CompletionItemKind.EnumMember;
    case "field":
      return vscode.CompletionItemKind.Field;
    case "param":
    case "variable":
      return vscode.CompletionItemKind.Variable;
    case "trait":
    case "service":
      return vscode.CompletionItemKind.Interface;
    case "layer":
      return vscode.CompletionItemKind.Class;
    case "const":
      return vscode.CompletionItemKind.Constant;
    case "type":
      return vscode.CompletionItemKind.Class;
  }
}

function toLanguageCompletionKind(
  category: LanguageItem["category"]
): vscode.CompletionItemKind {
  switch (category) {
    case "keyword":
      return vscode.CompletionItemKind.Keyword;
    case "constant":
      return vscode.CompletionItemKind.Constant;
    case "primitive":
    case "prelude":
      return vscode.CompletionItemKind.TypeParameter;
    case "attribute":
      return vscode.CompletionItemKind.Property;
  }
}

function toLanguageCompletionItem(
  item: LanguageItem,
  range?: vscode.Range
): vscode.CompletionItem {
  const completion = new vscode.CompletionItem(
    item.label,
    toLanguageCompletionKind(item.category)
  );
  completion.detail = item.detail;
  completion.insertText = item.label;
  if (range) {
    completion.range = range;
  }
  switch (item.category) {
    case "keyword":
    case "constant":
    case "attribute":
      completion.sortText = `2_${item.label}`;
      break;
    case "primitive":
      completion.sortText = `3_${item.label}`;
      break;
    case "prelude":
      completion.sortText = `4_${item.label}`;
      break;
  }
  return completion;
}

function toCompletionItem(
  entry: SymbolEntry,
  isInstance: boolean,
  sortPrefix?: string
): vscode.CompletionItem {
  const item = new vscode.CompletionItem(
    entry.name,
    toCompletionItemKind(entry.kind, isInstance)
  );
  item.detail = entry.signature;
  const doc = new vscode.MarkdownString();
  doc.appendCodeblock(entry.signature, "blood");
  item.documentation = doc;
  const prefix =
    sortPrefix ??
    (entry.source === "local" || entry.source === "workspace"
      ? "0"
      : entry.source === "std"
        ? "4"
        : "6");
  item.sortText = `${prefix}_${entry.name}`;
  return item;
}

function toCrossNamespaceCompletionItem(
  entry: SymbolEntry
): vscode.CompletionItem {
  const item = new vscode.CompletionItem(
    entry.fullName,
    toCompletionItemKind(entry.kind, false)
  );
  item.detail = entry.signature;
  item.insertText = entry.fullName;
  item.filterText = `${entry.name} ${entry.fullName}`;
  const doc = new vscode.MarkdownString();
  doc.appendCodeblock(entry.signature, "blood");
  item.documentation = doc;
  item.sortText = `6_${entry.name}`;
  return item;
}

function execFileText(
  command: string,
  args: string[],
  cwd: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout: MAP_TIMEOUT_MS,
        maxBuffer: MAP_MAX_BUFFER_BYTES,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
        } else {
          resolve({ stdout, stderr });
        }
      }
    );
  });
}

function hasBloodManifest(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, "package.blood")) ||
    fs.existsSync(path.join(dir, "workspace.blood"))
  );
}

/**
 * Provides auto-completion for Blood keywords, primitive/prelude types,
 * attributes, same-namespace declarations, cross-namespace symbols, standard
 * library (`std.sig`), bundled first-party packages (`pkg.sig`), workspace
 * members, and third-party dependencies (`blood map --sig --json --all`).
 */
export class BloodCompletionProvider
  implements vscode.CompletionItemProvider, vscode.Disposable
{
  private readonly index = new SymbolIndex();
  private readonly outputChannel: vscode.LogOutputChannel;
  private bloodCommand = "blood";
  private refreshTimer: NodeJS.Timeout | undefined;
  private workspaceRefreshSeq = 0;

  constructor(outputChannel: vscode.LogOutputChannel) {
    this.outputChannel = outputChannel;
  }

  public reloadAll(bloodCommand: string): void {
    this.bloodCommand = bloodCommand;
    this.loadSkillSignatures();
    this.scheduleWorkspaceRefresh();
  }

  public indexDocument(document: vscode.TextDocument): void {
    if (document.languageId !== "blood" || document.uri.scheme !== "file") {
      return;
    }
    const filePath = document.uri.fsPath;
    this.index.setFileEntries(
      filePath,
      parseBloodSource(document.getText(), filePath)
    );
  }

  public indexFile(filePath: string): void {
    try {
      const text = fs.readFileSync(filePath, "utf8");
      this.index.setFileEntries(filePath, parseBloodSource(text, filePath));
    } catch {
      this.index.removeFileEntries(filePath);
    }
  }

  public removeFile(filePath: string): void {
    this.index.removeFileEntries(filePath);
  }

  public scheduleWorkspaceRefresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refreshWorkspaceSymbols();
    }, REFRESH_DEBOUNCE_MS);
  }

  private loadSkillSignatures(): void {
    const config = vscode.workspace.getConfiguration(COMPLETION_CONFIG_SECTION);
    const includePkg = config.get<boolean>("includeFirstPartyPackages", true);

    this.index.clearSource("std");
    this.index.clearSource("pkg");

    const skillDir = findSkillDir(this.bloodCommand);
    if (!skillDir) {
      this.outputChannel.warn(
        `Blood completion: could not locate share/skill signatures for "${this.bloodCommand}".`
      );
      return;
    }

    const stdPath = path.join(skillDir, "std.sig");
    if (fs.existsSync(stdPath)) {
      try {
        const content = fs.readFileSync(stdPath, "utf8");
        const entries = parseSigFile(content, "std");
        this.index.addEntries(entries);
        this.outputChannel.info(
          `Blood completion: loaded ${entries.length} stdlib entries from ${stdPath}`
        );
      } catch (err) {
        this.outputChannel.warn(
          `Blood completion: failed to read ${stdPath}: ${String(err)}`
        );
      }
    }

    if (includePkg) {
      const pkgPath = path.join(skillDir, "pkg.sig");
      if (fs.existsSync(pkgPath)) {
        try {
          const content = fs.readFileSync(pkgPath, "utf8");
          const entries = parseSigFile(content, "pkg");
          this.index.addEntries(entries);
          this.outputChannel.info(
            `Blood completion: loaded ${entries.length} package entries from ${pkgPath}`
          );
        } catch (err) {
          this.outputChannel.warn(
            `Blood completion: failed to read ${pkgPath}: ${String(err)}`
          );
        }
      }
    }
  }

  private async refreshWorkspaceSymbols(): Promise<void> {
    const seq = ++this.workspaceRefreshSeq;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const collected: SymbolEntry[] = [];

    // Always index `.blood` files directly so same-namespace, priv, custom
    // namespaces, and non-manifest folders work immediately without blood check.
    await this.scanWorkspaceSourceFiles(seq);
    if (seq !== this.workspaceRefreshSeq) {
      return;
    }

    for (const folder of folders) {
      const folderPath = folder.uri.fsPath;
      if (!hasBloodManifest(folderPath)) {
        continue;
      }
      const entries = await this.loadWorkspaceMap(folderPath);
      collected.push(...entries);
    }

    if (seq !== this.workspaceRefreshSeq) {
      return;
    }

    this.index.clearSource("workspace");
    if (collected.length > 0) {
      this.index.addEntries(collected);
      this.outputChannel.info(
        `Blood completion: indexed ${collected.length} workspace/dependency entries`
      );
    }
  }

  private async scanWorkspaceSourceFiles(seq: number): Promise<void> {
    const uris = await vscode.workspace.findFiles("**/*.blood", EXCLUDE_GLOB);
    if (seq !== this.workspaceRefreshSeq) {
      return;
    }

    const openDocsByPath = new Map<string, vscode.TextDocument>();
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.languageId === "blood" && doc.uri.scheme === "file") {
        openDocsByPath.set(doc.uri.fsPath, doc);
      }
    }

    this.index.clearSource("local");
    const visited = new Set<string>();
    for (const uri of uris) {
      const filePath = uri.fsPath;
      visited.add(filePath);
      const openDoc = openDocsByPath.get(filePath);
      if (openDoc) {
        this.index.setFileEntries(
          filePath,
          parseBloodSource(openDoc.getText(), filePath)
        );
      } else {
        this.indexFile(filePath);
      }
    }

    for (const [filePath, doc] of openDocsByPath) {
      if (!visited.has(filePath)) {
        this.index.setFileEntries(
          filePath,
          parseBloodSource(doc.getText(), filePath)
        );
      }
    }
  }

  private async loadWorkspaceMap(folderPath: string): Promise<SymbolEntry[]> {
    try {
      const { stdout } = await execFileText(
        this.bloodCommand,
        ["map", "--sig", "--json", "--read-only-store", "--all"],
        folderPath
      );
      return parseMapJson(stdout);
    } catch {
      // Fallback without --read-only-store when no accepted head exists yet.
      try {
        const { stdout } = await execFileText(
          this.bloodCommand,
          ["map", "--sig", "--json", "--all"],
          folderPath
        );
        return parseMapJson(stdout);
      } catch (err) {
        this.outputChannel.warn(
          `Blood completion: blood map failed in ${folderPath}: ${String(err)}`
        );
        return [];
      }
    }
  }

  public provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    _token: vscode.CancellationToken,
    context: vscode.CompletionContext
  ): vscode.CompletionItem[] {
    const enabled = vscode.workspace
      .getConfiguration(COMPLETION_CONFIG_SECTION)
      .get<boolean>("enabled", true);
    if (!enabled) {
      return [];
    }

    const linePrefix = document.lineAt(position).text.slice(0, position.character);
    const lineCtx = getLineContext(linePrefix);
    if (lineCtx.mode === "comment" || lineCtx.mode === "raw_string") {
      return [];
    }

    // Re-parse the active document so newly typed declarations appear immediately.
    this.indexDocument(document);

    const text = document.getText();
    const offset = document.offsetAt(position);
    const currentFilePath =
      document.uri.scheme === "file" ? document.uri.fsPath : undefined;

    // Inside `"..."` strings, only complete `$` / `$ident` variable interpolations.
    if (lineCtx.mode === "string") {
      if (lineCtx.dollarStart === undefined) {
        return [];
      }
      const range = new vscode.Range(
        position.line,
        lineCtx.dollarStart,
        position.line,
        position.character
      );
      const items: vscode.CompletionItem[] = [];
      const seen = new Set<string>();
      const pushVar = (entry: SymbolEntry, sortPrefix: string) => {
        if (seen.has(entry.name)) {
          return;
        }
        seen.add(entry.name);
        const item = toCompletionItem(entry, false, sortPrefix);
        item.label = `$${entry.name}`;
        item.insertText = `$${entry.name}`;
        item.range = range;
        items.push(item);
      };

      for (const local of getLocalBindings(text, offset)) {
        pushVar(local, "0");
      }
      const bare = this.index.getBareCompletions(text, offset, currentFilePath);
      for (const entry of bare.sameNamespace) {
        if (entry.kind === "const") {
          pushVar(entry, "1");
        }
      }
      return items;
    }

    // Trigger `{` is only meant to open `${...}` interpolation suggestions.
    if (context.triggerCharacter === "{" && lineCtx.mode !== "interp") {
      return [];
    }
    if (context.triggerCharacter === "$") {
      return [];
    }

    const exprPrefix = lineCtx.mode === "interp" ? lineCtx.exprPrefix : linePrefix;

    const attrStart = findAttributeStart(exprPrefix);
    if (attrStart !== -1 && lineCtx.mode === "code") {
      const range = new vscode.Range(
        position.line,
        attrStart,
        position.line,
        position.character
      );
      return BLOOD_ATTRIBUTE_ITEMS.map((item) =>
        toLanguageCompletionItem(item, range)
      );
    }

    const dotPrefix = extractDotPrefix(linePrefix);
    if (dotPrefix) {
      const result = this.index.lookupAfterDot(
        dotPrefix,
        text,
        offset,
        currentFilePath
      );
      return result.entries.map((entry) =>
        toCompletionItem(entry, result.isInstance)
      );
    }

    if (context.triggerCharacter === "." || context.triggerCharacter === "@") {
      return [];
    }

    const items: vscode.CompletionItem[] = [];
    const seenLabels = new Set<string>();

    for (const local of getLocalBindings(text, offset)) {
      if (seenLabels.has(local.name)) {
        continue;
      }
      seenLabels.add(local.name);
      items.push(toCompletionItem(local, false, "0"));
    }

    const bare = this.index.getBareCompletions(text, offset, currentFilePath);

    for (const entry of bare.sameNamespace) {
      if (seenLabels.has(entry.name)) {
        continue;
      }
      seenLabels.add(entry.name);
      items.push(toCompletionItem(entry, false, "1"));
    }

    for (const langItem of BLOOD_LANGUAGE_ITEMS) {
      if (seenLabels.has(langItem.label)) {
        continue;
      }
      seenLabels.add(langItem.label);
      items.push(toLanguageCompletionItem(langItem));
    }

    for (const entry of bare.roots) {
      if (seenLabels.has(entry.name)) {
        continue;
      }
      seenLabels.add(entry.name);
      items.push(
        toCompletionItem(
          entry,
          false,
          entry.source === "local" || entry.source === "workspace"
            ? "5"
            : entry.source === "std"
              ? "5"
              : "7"
        )
      );
    }

    for (const entry of bare.crossNamespace) {
      if (seenLabels.has(entry.fullName)) {
        continue;
      }
      seenLabels.add(entry.fullName);
      items.push(toCrossNamespaceCompletionItem(entry));
    }

    return items;
  }

  public dispose(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }
}
