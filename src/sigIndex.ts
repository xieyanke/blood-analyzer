import * as fs from "fs";
import * as path from "path";
import { getActiveNamespace } from "./sourceParser";

export type SymbolKindTag =
  | "namespace"
  | "fn"
  | "struct"
  | "enum"
  | "union"
  | "enumMember"
  | "field"
  | "param"
  | "variable"
  | "trait"
  | "service"
  | "layer"
  | "bundle"
  | "const"
  | "type";

export type SymbolSource = "pkg" | "std" | "workspace" | "local";

export interface SymbolEntry {
  fullName: string;
  name: string;
  kind: SymbolKindTag;
  signature: string;
  source: SymbolSource;
  returnType?: string;
  firstParamType?: string;
  visibility?: "pub" | "priv";
  filePath?: string;
  namespace?: string;
}

export interface LookupResult {
  entries: SymbolEntry[];
  isInstance: boolean;
  resolvedPrefix: string;
}

export interface BareCompletionResult {
  sameNamespace: SymbolEntry[];
  crossNamespace: SymbolEntry[];
  roots: SymbolEntry[];
}

const SOURCE_PRIORITY: Record<SymbolSource, number> = {
  pkg: 1,
  std: 2,
  workspace: 3,
  local: 4,
};

const PRELUDE_TYPE_MAP: Record<string, string> = {
  Vec: "std.Vec",
  Box: "std.Box",
  Option: "std.Option",
  Result: "std.Result",
  Map: "std.Map",
  Set: "std.Set",
  OrderedMap: "std.OrderedMap",
  SecureMap: "std.SecureMap",
  VecDeque: "std.VecDeque",
  Ordering: "std.Ordering",
  NotFound: "std.NotFound",
  Malformed: "std.Malformed",
  Overflow: "std.Overflow",
  Eq: "std.Eq",
  Ord: "std.Ord",
  Hash: "std.Hash",
  Show: "std.Show",
  Copy: "std.Copy",
  Clone: "std.Clone",
  Default: "std.Default",
  Discard: "std.Discard",
  Storable: "std.Storable",
  Portable: "std.Portable",
  Shareable: "std.Shareable",
  Shared: "std.sync.Shared",
  Mutex: "std.sync.Mutex",
  Atomic: "std.sync.Atomic",
  Channel: "std.sync.Channel",
  Sink: "std.sync.Sink",
  Task: "std.tasks.Task",
  Arena: "std.mem.Arena",
  Unsafe: "std.Unsafe",
  str: "std.text",
  "[u8]": "std.bytes",
};

const DECL_LINE_RE =
  /^(?:(?:linear|shareable|extern|pub|priv)\s+)*(fn|struct|enum|trait|service|layer|bundle|const|type)\s+([A-Za-z_][A-Za-z0-9_.]*)/;

function splitTopLevelMembers(body: string): string[] {
  const trimmed = body.trim();
  if (!trimmed) {
    return [];
  }
  const hasTopLevelComma = (() => {
    let depth = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === "{" || ch === "(" || ch === "[" || ch === "<") {
        depth++;
      } else if (ch === "}" || ch === ")" || ch === "]" || ch === ">") {
        depth = Math.max(0, depth - 1);
      } else if (ch === "," && depth === 0) {
        return true;
      }
    }
    return false;
  })();

  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "{" || ch === "(" || ch === "[" || ch === "<") {
      depth++;
    } else if (ch === "}" || ch === ")" || ch === "]" || ch === ">") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      if (hasTopLevelComma && ch === ",") {
        const piece = trimmed.slice(start, i).trim();
        if (piece) {
          parts.push(piece);
        }
        start = i + 1;
      } else if (!hasTopLevelComma && /\s/.test(ch)) {
        // Group payload tokens like `Other { code: i32 }` or `Null(NullArray)` with their variant name.
        let j = i;
        while (j < trimmed.length && /\s/.test(trimmed[j])) {
          j++;
        }
        if (j < trimmed.length && (trimmed[j] === "{" || trimmed[j] === "(")) {
          continue;
        }
        const piece = trimmed.slice(start, i).trim();
        if (piece) {
          parts.push(piece);
        }
        start = j;
        i = j - 1;
      }
    }
  }
  const tail = trimmed.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function extractBraceBody(line: string): string | undefined {
  const openIdx = line.indexOf("{");
  if (openIdx === -1) {
    return undefined;
  }
  const closeIdx = line.lastIndexOf("}");
  if (closeIdx <= openIdx) {
    return undefined;
  }
  return line.slice(openIdx + 1, closeIdx);
}

function extractMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function skipBalancedGenerics(text: string, idx: number): number {
  if (text[idx] !== "<") {
    return idx;
  }
  let depth = 0;
  for (let i = idx; i < text.length; i++) {
    if (text[i] === "<") {
      depth++;
    } else if (text[i] === ">") {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return idx;
}

export function normalizeTypeName(raw: string): string {
  let cleaned = raw.trim();
  while (
    cleaned.startsWith("mut ") ||
    cleaned.startsWith("move ") ||
    cleaned.startsWith("view ")
  ) {
    cleaned = cleaned.replace(/^(?:mut|move|view)\s+/, "");
  }
  const genericStart = cleaned.indexOf("<");
  if (genericStart !== -1) {
    cleaned = cleaned.slice(0, genericStart).trim();
  }
  return cleaned;
}

function extractFnSignatureMeta(
  line: string,
  nameEndIdx: number
): { firstParamType?: string; returnType?: string } {
  let idx = nameEndIdx;
  while (idx < line.length && /\s/.test(line[idx])) {
    idx++;
  }
  idx = skipBalancedGenerics(line, idx);
  while (idx < line.length && /\s/.test(line[idx])) {
    idx++;
  }
  if (line[idx] !== "(") {
    return {};
  }
  const closeIdx = extractMatchingParen(line, idx);
  if (closeIdx === -1) {
    return {};
  }

  let firstParamType: string | undefined;
  const paramsText = line.slice(idx + 1, closeIdx).trim();
  if (paramsText.length > 0) {
    let depth = 0;
    let firstParam = paramsText;
    for (let i = 0; i < paramsText.length; i++) {
      const ch = paramsText[i];
      if (ch === "<" || ch === "(" || ch === "[" || ch === "{") {
        depth++;
      } else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (ch === "," && depth === 0) {
        firstParam = paramsText.slice(0, i);
        break;
      }
    }
    const colonIdx = firstParam.indexOf(":");
    if (colonIdx !== -1) {
      firstParamType = normalizeTypeName(firstParam.slice(colonIdx + 1));
    }
  }

  let returnType: string | undefined;
  const afterParams = line.slice(closeIdx + 1).trim();
  if (afterParams.startsWith("->")) {
    const rawRet = afterParams.slice(2).trim();
    const stopMatch = /\s+(?:needs|fails|from|requires|ensures|where|=)\b/.exec(
      rawRet
    );
    const retExpr = (stopMatch ? rawRet.slice(0, stopMatch.index) : rawRet).trim();
    if (retExpr.length > 0 && retExpr !== "()") {
      returnType = normalizeTypeName(retExpr);
    }
  }

  return { firstParamType, returnType };
}

function shortName(fullName: string): string {
  const dotIdx = fullName.lastIndexOf(".");
  return dotIdx === -1 ? fullName : fullName.slice(dotIdx + 1);
}

/**
 * Parses a Blood `.sig` index file (`std.sig` or `pkg.sig`) into symbol entries,
 * including enum variants and struct fields when present on the declaration line.
 */
export function parseSigFile(
  content: string,
  source: "std" | "pkg"
): SymbolEntry[] {
  const entries: SymbolEntry[] = [];
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("impl")) {
      continue;
    }
    const match = DECL_LINE_RE.exec(line);
    if (!match) {
      continue;
    }
    const kind = match[1] as SymbolKindTag;
    const fullName = match[2];
    const entry: SymbolEntry = {
      fullName,
      name: shortName(fullName),
      kind,
      signature: line,
      source,
    };

    if (kind === "fn") {
      const meta = extractFnSignatureMeta(line, match[0].length);
      entry.firstParamType = meta.firstParamType;
      entry.returnType = meta.returnType;
    }
    entries.push(entry);

    if (kind === "enum") {
      const body = extractBraceBody(line);
      if (body) {
        for (const variant of splitTopLevelMembers(body)) {
          const vm = /^([A-Z][A-Za-z0-9_]*)/.exec(variant);
          if (!vm) {
            continue;
          }
          entries.push({
            fullName: `${fullName}.${vm[1]}`,
            name: vm[1],
            kind: "enumMember",
            signature: `${fullName}.${variant}`,
            source,
          });
        }
      }
    } else if (kind === "struct") {
      const body = extractBraceBody(line);
      if (body) {
        for (const member of splitTopLevelMembers(body)) {
          if (member === ".." || member.startsWith("priv ")) {
            continue;
          }
          const fm = /^(?:pub\s+)?([a-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/.exec(member);
          if (!fm) {
            continue;
          }
          const fieldType = normalizeTypeName(fm[2].split("=")[0]);
          entries.push({
            fullName: `${fullName}.${fm[1]}`,
            name: fm[1],
            kind: "field",
            signature: `${fm[1]}: ${fm[2].trim()}`,
            source,
            returnType: fieldType,
          });
        }
      }
    }
  }

  return entries;
}

interface BloodMapSig {
  name?: string;
  kind?: string;
  visibility?: string;
  sig?: string;
}

function mapKindToTag(kind: string | undefined): SymbolKindTag | undefined {
  switch (kind) {
    case "fn":
    case "struct":
    case "enum":
    case "union":
    case "trait":
    case "service":
    case "layer":
    case "bundle":
    case "const":
    case "type":
      return kind;
    default:
      return undefined;
  }
}

/**
 * Parses JSON output from `blood map --sig --json`.
 */
export function parseMapJson(jsonText: string): SymbolEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") {
    return [];
  }
  const sigs = (parsed as { sigs?: unknown }).sigs;
  if (!Array.isArray(sigs)) {
    return [];
  }

  const entries: SymbolEntry[] = [];
  for (const item of sigs as BloodMapSig[]) {
    if (!item || typeof item.name !== "string" || item.name.length === 0) {
      continue;
    }
    if (item.visibility === "priv") {
      continue;
    }
    const kind = mapKindToTag(item.kind);
    if (!kind) {
      continue;
    }
    const signature =
      typeof item.sig === "string" && item.sig.length > 0
        ? item.sig
        : `${kind} ${item.name}`;
    const entry: SymbolEntry = {
      fullName: item.name,
      name: shortName(item.name),
      kind,
      signature,
      source: "workspace",
    };
    if (kind === "fn") {
      const dm = DECL_LINE_RE.exec(signature.trim());
      if (dm) {
        const meta = extractFnSignatureMeta(signature.trim(), dm[0].length);
        entry.firstParamType = meta.firstParamType;
        entry.returnType = meta.returnType;
      }
    }
    entries.push(entry);
  }

  return entries;
}

/**
 * Finds the Blood toolchain's `share/skill` directory containing `std.sig` and `pkg.sig`.
 */
export function findSkillDir(
  bloodCommand: string,
  options: {
    pathEnv?: string;
    platform?: NodeJS.Platform;
    existsSync?: (candidate: string) => boolean;
    realpathSync?: (candidate: string) => string;
  } = {}
): string | undefined {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;
  const realpathSync = options.realpathSync ?? fs.realpathSync;

  let executablePath: string | undefined;
  if (path.isAbsolute(bloodCommand) || bloodCommand.includes(path.sep)) {
    if (existsSync(bloodCommand)) {
      executablePath = bloodCommand;
    }
  } else {
    const exeName =
      platform === "win32" && !bloodCommand.endsWith(".exe")
        ? `${bloodCommand}.exe`
        : bloodCommand;
    const delimiter = platform === "win32" ? ";" : ":";
    for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
      const candidate = path.join(dir, exeName);
      if (existsSync(candidate)) {
        executablePath = candidate;
        break;
      }
    }
  }

  if (!executablePath) {
    return undefined;
  }

  let resolved = executablePath;
  try {
    resolved = realpathSync(executablePath);
  } catch {
    // Keep original path if symlink resolution fails.
  }

  const skillDir = path.join(path.dirname(resolved), "share", "skill");
  if (
    existsSync(path.join(skillDir, "std.sig")) ||
    existsSync(path.join(skillDir, "pkg.sig"))
  ) {
    return skillDir;
  }
  return undefined;
}

export type LineContext =
  | { mode: "code" }
  | { mode: "comment" }
  | { mode: "raw_string" }
  | { mode: "string"; dollarStart?: number }
  | { mode: "interp"; exprPrefix: string };

interface ScanFrame {
  kind: "string" | "raw_string" | "interp";
  rawHashes?: number;
  interpStart?: number;
  braceDepth?: number;
}

/**
 * Analyzes the syntactic context at the end of `lineBeforeCursor`, distinguishing
 * normal code, `//` comments, raw/byte/C strings, regular `"..."` strings (with
 * `$var` interpolation detection and `$$` escaping), and `${...}` expressions
 * (including nested interpolated strings).
 */
export function getLineContext(lineBeforeCursor: string): LineContext {
  const stack: ScanFrame[] = [];
  let i = 0;

  while (i < lineBeforeCursor.length) {
    const top = stack[stack.length - 1];
    const ch = lineBeforeCursor[i];

    if (top?.kind === "raw_string") {
      if (ch === '"') {
        const hashes = top.rawHashes ?? 0;
        if (hashes === 0) {
          stack.pop();
          i++;
          continue;
        }
        let ok = true;
        for (let h = 1; h <= hashes; h++) {
          if (lineBeforeCursor[i + h] !== "#") {
            ok = false;
            break;
          }
        }
        if (ok) {
          stack.pop();
          i += 1 + hashes;
          continue;
        }
      }
      i++;
      continue;
    }

    if (top?.kind === "string") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        stack.pop();
        i++;
        continue;
      }
      if (ch === "$" && lineBeforeCursor[i + 1] === "$") {
        i += 2;
        continue;
      }
      if (ch === "$" && lineBeforeCursor[i + 1] === "{") {
        stack.push({ kind: "interp", interpStart: i + 2, braceDepth: 0 });
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // Either top-level code or inside `${ ... }` interpolation expression.
    if (ch === "/" && lineBeforeCursor[i + 1] === "/") {
      return { mode: "comment" };
    }
    if (ch === "'") {
      // Skip single-quoted char literal so `'"'` does not toggle string mode.
      let j = i + 1;
      if (lineBeforeCursor[j] === "\\") {
        j += 2;
      } else {
        j += 1;
      }
      if (lineBeforeCursor[j] === "'") {
        i = j + 1;
        continue;
      }
      i++;
      continue;
    }
    if (
      ch === "r" &&
      (i === 0 || !/[A-Za-z0-9_]/.test(lineBeforeCursor[i - 1])) &&
      (lineBeforeCursor[i + 1] === '"' || lineBeforeCursor[i + 1] === "#")
    ) {
      let hashes = 0;
      let j = i + 1;
      while (lineBeforeCursor[j] === "#") {
        hashes++;
        j++;
      }
      if (lineBeforeCursor[j] === '"') {
        stack.push({ kind: "raw_string", rawHashes: hashes });
        i = j + 1;
        continue;
      }
    }
    if (
      (ch === "b" || ch === "c") &&
      (i === 0 || !/[A-Za-z0-9_]/.test(lineBeforeCursor[i - 1])) &&
      lineBeforeCursor[i + 1] === '"'
    ) {
      stack.push({ kind: "raw_string", rawHashes: 0 });
      i += 2;
      continue;
    }
    if (ch === '"') {
      stack.push({ kind: "string" });
      i++;
      continue;
    }
    if (top?.kind === "interp") {
      if (ch === "{") {
        top.braceDepth = (top.braceDepth ?? 0) + 1;
      } else if (ch === "}") {
        if ((top.braceDepth ?? 0) === 0) {
          stack.pop();
        } else {
          top.braceDepth = (top.braceDepth ?? 0) - 1;
        }
      }
    }
    i++;
  }

  const top = stack[stack.length - 1];
  if (!top) {
    return { mode: "code" };
  }
  if (top.kind === "raw_string") {
    return { mode: "raw_string" };
  }
  if (top.kind === "interp") {
    return {
      mode: "interp",
      exprPrefix: lineBeforeCursor.slice(top.interpStart ?? 0),
    };
  }

  // Inside a regular `"..."` string: detect trailing unescaped `$` or `$ident`.
  const dollarStart = findTrailingInterpolationDollar(lineBeforeCursor);
  return dollarStart !== undefined
    ? { mode: "string", dollarStart }
    : { mode: "string" };
}

function findTrailingInterpolationDollar(line: string): number | undefined {
  let i = line.length - 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(line[i])) {
    i--;
  }
  if (i < 0 || line[i] !== "$") {
    return undefined;
  }
  // Reject identifier chars immediately before `$`? No, `"hi$name"` is valid in Blood.
  // Reject escaped `$$` (odd number of `$` immediately before ident is active; even is escaped).
  let dollarRun = 0;
  let k = i;
  while (k >= 0 && line[k] === "$") {
    dollarRun++;
    k--;
  }
  if (dollarRun % 2 === 0) {
    return undefined;
  }
  // Also ensure the `$` is not preceded by a lone backslash escape (e.g. `\$`).
  let backslashes = 0;
  while (k >= 0 && line[k] === "\\") {
    backslashes++;
    k--;
  }
  if (backslashes % 2 === 1) {
    return undefined;
  }
  // Ensure the identifier (if present) starts with `[A-Za-z_]`, not a digit (`$1` is not an ident).
  const afterDollar = line.slice(i + 1);
  if (afterDollar.length > 0 && !/^[A-Za-z_]/.test(afterDollar)) {
    return undefined;
  }
  return i;
}

/**
 * Returns true when the end of `lineBeforeCursor` lies inside a `//` comment
 * or a string literal (excluding `${...}` expression interiors).
 */
export function isInCommentOrString(lineBeforeCursor: string): boolean {
  const ctx = getLineContext(lineBeforeCursor);
  return ctx.mode !== "code" && ctx.mode !== "interp";
}

/**
 * Extracts the dotted identifier prefix immediately before the cursor's `.`.
 * Returns `undefined` when inside a line comment or non-interpolation string.
 */
export function extractDotPrefix(lineBeforeCursor: string): string | undefined {
  const ctx = getLineContext(lineBeforeCursor);
  if (ctx.mode !== "code" && ctx.mode !== "interp") {
    return undefined;
  }
  const target = ctx.mode === "interp" ? ctx.exprPrefix : lineBeforeCursor;
  const match = /([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\.[A-Za-z0-9_]*$/.exec(
    target
  );
  return match ? match[1] : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function typesMatch(candidateRaw: string, receiverType: string): boolean {
  const candidate = normalizeTypeName(candidateRaw);
  if (candidate === receiverType) {
    return true;
  }
  const candidateShort = shortName(candidate);
  const receiverShort = shortName(receiverType);
  if (candidateShort === receiverShort) {
    return true;
  }
  const mappedCandidate = PRELUDE_TYPE_MAP[candidate];
  const mappedReceiver = PRELUDE_TYPE_MAP[receiverType];
  if (mappedCandidate && mappedCandidate === receiverType) {
    return true;
  }
  if (mappedReceiver && mappedReceiver === candidate) {
    return true;
  }
  return false;
}

export class SymbolIndex {
  private readonly baseByPrefix = new Map<string, Map<string, SymbolEntry>>();
  private readonly baseByFullName = new Map<string, SymbolEntry>();
  private readonly baseRoots = new Map<string, SymbolEntry>();
  private readonly workspaceRoots = new Set<string>();

  private readonly localByFile = new Map<string, SymbolEntry[]>();
  private readonly localByPrefix = new Map<string, Map<string, SymbolEntry>>();
  private readonly localByFullName = new Map<string, SymbolEntry>();
  private readonly localRoots = new Map<string, SymbolEntry>();
  private readonly localNamespaces = new Set<string>();

  clearSource(source: SymbolSource): void {
    if (source === "local") {
      this.localByFile.clear();
      this.rebuildLocalOverlay();
      return;
    }
    const kept: SymbolEntry[] = [];
    for (const entry of this.baseByFullName.values()) {
      if (entry.source !== source) {
        kept.push(entry);
      }
    }
    this.baseByPrefix.clear();
    this.baseByFullName.clear();
    this.baseRoots.clear();
    if (source === "workspace") {
      this.workspaceRoots.clear();
    }
    this.addEntries(kept);
  }

  setFileEntries(filePath: string, entries: SymbolEntry[]): void {
    this.localByFile.set(filePath, entries);
    this.rebuildLocalOverlay();
  }

  removeFileEntries(filePath: string): void {
    if (this.localByFile.delete(filePath)) {
      this.rebuildLocalOverlay();
    }
  }

  private rebuildLocalOverlay(): void {
    this.localByPrefix.clear();
    this.localByFullName.clear();
    this.localRoots.clear();
    this.localNamespaces.clear();

    for (const fileEntries of this.localByFile.values()) {
      for (const entry of fileEntries) {
        if (entry.namespace) {
          this.localNamespaces.add(entry.namespace);
        }
        this.insertInto(
          entry,
          this.localByPrefix,
          this.localByFullName,
          this.localRoots
        );
        this.ensureIntermediateNamespaces(
          entry,
          this.localByPrefix,
          this.localByFullName,
          this.localRoots
        );
      }
    }
  }

  addEntries(entries: SymbolEntry[]): void {
    for (const entry of entries) {
      if (entry.source === "local") {
        const key = entry.filePath ?? "__local__";
        const bucket = this.localByFile.get(key) ?? [];
        bucket.push(entry);
        this.localByFile.set(key, bucket);
        continue;
      }
      this.insertInto(
        entry,
        this.baseByPrefix,
        this.baseByFullName,
        this.baseRoots
      );
      if (entry.source === "workspace") {
        const parts = entry.fullName.split(".");
        if (parts.length > 0) {
          this.workspaceRoots.add(parts[0]);
        }
      }
      this.ensureIntermediateNamespaces(
        entry,
        this.baseByPrefix,
        this.baseByFullName,
        this.baseRoots
      );
    }
    if (entries.some((e) => e.source === "local")) {
      this.rebuildLocalOverlay();
    }
  }

  private ensureIntermediateNamespaces(
    entry: SymbolEntry,
    byPrefix: Map<string, Map<string, SymbolEntry>>,
    byFullName: Map<string, SymbolEntry>,
    roots: Map<string, SymbolEntry>
  ): void {
    const parts = entry.fullName.split(".");
    for (let i = 1; i < parts.length; i++) {
      const nsName = parts.slice(0, i).join(".");
      if (!byFullName.has(nsName)) {
        this.insertInto(
          {
            fullName: nsName,
            name: parts[i - 1],
            kind: "namespace",
            signature: `namespace ${nsName}`,
            source: entry.source,
          },
          byPrefix,
          byFullName,
          roots
        );
      }
    }
  }

  private insertInto(
    entry: SymbolEntry,
    byPrefix: Map<string, Map<string, SymbolEntry>>,
    byFullName: Map<string, SymbolEntry>,
    roots: Map<string, SymbolEntry>
  ): void {
    const prev = byFullName.get(entry.fullName);
    if (prev && !this.shouldReplace(prev, entry)) {
      return;
    }
    byFullName.set(entry.fullName, entry);

    const dotIdx = entry.fullName.lastIndexOf(".");
    if (dotIdx === -1) {
      roots.set(entry.name, entry);
      return;
    }
    const prefix = entry.fullName.slice(0, dotIdx);
    let bucket = byPrefix.get(prefix);
    if (!bucket) {
      bucket = new Map<string, SymbolEntry>();
      byPrefix.set(prefix, bucket);
    }
    bucket.set(entry.name, entry);
  }

  private shouldReplace(prev: SymbolEntry, next: SymbolEntry): boolean {
    if (prev.kind === "namespace" && next.kind !== "namespace") {
      return true;
    }
    if (prev.kind !== "namespace" && next.kind === "namespace") {
      return false;
    }
    return SOURCE_PRIORITY[next.source] >= SOURCE_PRIORITY[prev.source];
  }

  private hasPrefix(prefix: string): boolean {
    return this.localByPrefix.has(prefix) || this.baseByPrefix.has(prefix);
  }

  private getByFullName(fullName: string): SymbolEntry | undefined {
    const local = this.localByFullName.get(fullName);
    const base = this.baseByFullName.get(fullName);
    if (!local) {
      return base;
    }
    if (!base) {
      return local;
    }
    return this.shouldReplace(base, local) ? local : base;
  }

  private mergedBucket(prefix: string): Map<string, SymbolEntry> {
    const merged = new Map<string, SymbolEntry>();
    const base = this.baseByPrefix.get(prefix);
    if (base) {
      for (const [name, entry] of base) {
        merged.set(name, entry);
      }
    }
    const local = this.localByPrefix.get(prefix);
    if (local) {
      for (const [name, entry] of local) {
        const prev = merged.get(name);
        if (!prev || this.shouldReplace(prev, entry)) {
          merged.set(name, entry);
        }
      }
    }
    return merged;
  }

  getRootEntries(): SymbolEntry[] {
    const merged = new Map<string, SymbolEntry>();
    for (const [name, entry] of this.baseRoots) {
      merged.set(name, entry);
    }
    for (const [name, entry] of this.localRoots) {
      const prev = merged.get(name);
      if (!prev || this.shouldReplace(prev, entry)) {
        merged.set(name, entry);
      }
    }
    return Array.from(merged.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  }

  /**
   * Returns bare-name completion groups for the cursor position:
   * - `sameNamespace`: all items declared in the active namespace (including `priv`).
   * - `crossNamespace`: public top-level items from other workspace/local namespaces.
   * - `roots`: root namespaces/packages across local, workspace, `std`, and `pkg`.
   */
  getBareCompletions(
    documentText: string,
    cursorOffset: number,
    currentFilePath?: string
  ): BareCompletionResult {
    const activeNs = getActiveNamespace(documentText, cursorOffset);
    const sameNamespace: SymbolEntry[] = [];
    const seenSame = new Set<string>();

    if (activeNs) {
      for (const entry of this.mergedBucket(activeNs).values()) {
        if (entry.kind === "namespace") {
          continue;
        }
        seenSame.add(entry.fullName);
        sameNamespace.push(entry);
      }
    } else if (currentFilePath) {
      // Files without a `namespace` declaration expose only their own top-level items bare.
      for (const entry of this.localRoots.values()) {
        if (entry.kind === "namespace" || entry.filePath !== currentFilePath) {
          continue;
        }
        seenSame.add(entry.fullName);
        sameNamespace.push(entry);
      }
    }

    const crossMap = new Map<string, SymbolEntry>();
    const collectCross = (map: Map<string, SymbolEntry>) => {
      for (const entry of map.values()) {
        if (entry.source !== "local" && entry.source !== "workspace") {
          continue;
        }
        if (entry.kind === "namespace" || entry.kind === "field" || entry.kind === "enumMember") {
          continue;
        }
        if (entry.visibility === "priv") {
          continue;
        }
        if (seenSame.has(entry.fullName)) {
          continue;
        }
        if (!entry.fullName.includes(".")) {
          continue;
        }
        // Skip companion methods (e.g. `ns.Type.method`) so bare cross-namespace stays focused.
        const parentName = entry.fullName.slice(0, entry.fullName.lastIndexOf("."));
        const parentEntry = this.getByFullName(parentName);
        if (parentEntry && parentEntry.kind !== "namespace") {
          continue;
        }
        const prev = crossMap.get(entry.fullName);
        if (!prev || this.shouldReplace(prev, entry)) {
          crossMap.set(entry.fullName, entry);
        }
      }
    };

    collectCross(this.baseByFullName);
    collectCross(this.localByFullName);

    sameNamespace.sort((a, b) => a.name.localeCompare(b.name));
    const crossNamespace = Array.from(crossMap.values()).sort((a, b) =>
      a.fullName.localeCompare(b.fullName)
    );

    return {
      sameNamespace,
      crossNamespace,
      roots: this.getRootEntries(),
    };
  }

  resolvePrefix(rawPrefix: string): string | undefined {
    if (this.hasPrefix(rawPrefix)) {
      return rawPrefix;
    }
    const mapped = PRELUDE_TYPE_MAP[rawPrefix];
    if (mapped && this.hasPrefix(mapped)) {
      return mapped;
    }
    const segments = rawPrefix.split(".");
    if (segments.length > 1) {
      const headMapped = PRELUDE_TYPE_MAP[segments[0]];
      if (headMapped) {
        const joined = `${headMapped}.${segments.slice(1).join(".")}`;
        if (this.hasPrefix(joined)) {
          return joined;
        }
      }
    }
    return undefined;
  }

  /**
   * Resolves completions immediately following `prefix.` — checking exact
   * namespaces/types/services (including prelude aliases), bare types in the
   * active namespace, and lightweight local-binding type inference.
   */
  lookupAfterDot(
    prefix: string,
    documentText: string,
    cursorOffset: number,
    currentFilePath?: string
  ): LookupResult {
    const activeNs = getActiveNamespace(documentText, cursorOffset);
    const exact = this.resolvePrefix(prefix);
    if (exact) {
      return {
        entries: this.filterVisible(this.sortedBucket(exact), currentFilePath),
        isInstance: false,
        resolvedPrefix: exact,
      };
    }

    // Resolve bare types/enums/services declared inside the active namespace (e.g. `User.`).
    if (activeNs) {
      const nsQualified = `${activeNs}.${prefix}`;
      const nsEntry = this.getByFullName(nsQualified);
      if (nsEntry && nsEntry.kind !== "namespace" && this.hasPrefix(nsQualified)) {
        return {
          entries: this.filterVisible(
            this.sortedBucket(nsQualified),
            currentFilePath
          ),
          isInstance: false,
          resolvedPrefix: nsQualified,
        };
      }
    }

    const receiverType = this.inferReceiverType(
      documentText,
      cursorOffset,
      prefix,
      activeNs
    );
    if (!receiverType) {
      return { entries: [], isInstance: false, resolvedPrefix: prefix };
    }

    const resolved = this.resolveTypePath(receiverType, activeNs);
    if (!resolved) {
      return { entries: [], isInstance: true, resolvedPrefix: receiverType };
    }

    const all = this.filterVisible(this.sortedBucket(resolved), currentFilePath);
    if (all.length === 0) {
      return { entries: [], isInstance: true, resolvedPrefix: resolved };
    }

    const filtered = all.filter((entry) => {
      if (entry.kind === "field") {
        return true;
      }
      if (entry.kind === "fn" && entry.firstParamType) {
        return typesMatch(entry.firstParamType, resolved);
      }
      return false;
    });

    return {
      entries: filtered.length > 0 ? filtered : all,
      isInstance: true,
      resolvedPrefix: resolved,
    };
  }

  private filterVisible(
    entries: SymbolEntry[],
    currentFilePath: string | undefined
  ): SymbolEntry[] {
    return entries.filter((entry) => {
      if (entry.visibility !== "priv") {
        return true;
      }
      return currentFilePath !== undefined && entry.filePath === currentFilePath;
    });
  }

  private sortedBucket(prefix: string): SymbolEntry[] {
    return Array.from(this.mergedBucket(prefix).values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  }

  private resolveTypePath(
    rawType: string,
    activeNs: string | undefined
  ): string | undefined {
    const normalized = normalizeTypeName(rawType);
    const exact = this.resolvePrefix(normalized);
    if (exact) {
      return exact;
    }

    if (activeNs) {
      const qualified = `${activeNs}.${normalized}`;
      if (this.hasPrefix(qualified)) {
        return qualified;
      }
    }

    for (const root of new Set([
      ...this.workspaceRoots,
      ...this.localNamespaces,
    ])) {
      const qualified = `${root}.${normalized}`;
      if (this.hasPrefix(qualified)) {
        return qualified;
      }
    }

    return undefined;
  }

  private inferReceiverType(
    documentText: string,
    cursorOffset: number,
    receiver: string,
    activeNs: string | undefined
  ): string | undefined {
    if (receiver.includes(".")) {
      const dotIdx = receiver.lastIndexOf(".");
      const parent = receiver.slice(0, dotIdx);
      const field = receiver.slice(dotIdx + 1);
      const parentType = this.inferReceiverType(
        documentText,
        cursorOffset,
        parent,
        activeNs
      );
      const resolvedParent = parentType
        ? this.resolveTypePath(parentType, activeNs)
        : this.resolvePrefix(parent) ??
          (activeNs && this.hasPrefix(`${activeNs}.${parent}`)
            ? `${activeNs}.${parent}`
            : undefined);
      if (resolvedParent) {
        const entry = this.getByFullName(`${resolvedParent}.${field}`);
        if (entry?.returnType) {
          return entry.returnType;
        }
      }
      return undefined;
    }

    const before = documentText.slice(0, cursorOffset);
    const escaped = escapeRegExp(receiver);

    // Prefer the most recent declaration before the cursor.
    const typedPatterns = [
      new RegExp(
        `\\blet\\s+${escaped}\\s*:\\s*(?:view\\s+|mut\\s+|move\\s+)?([A-Za-z_\\[][A-Za-z0-9_.<>\\[\\]]*)`,
        "g"
      ),
      new RegExp(
        `(?:[(,]\\s*)(?:mut\\s+|move\\s+)?${escaped}\\s*:\\s*(?:view\\s+|mut\\s+|move\\s+)?([A-Za-z_\\[][A-Za-z0-9_.<>\\[\\]]*)`,
        "g"
      ),
    ];

    let bestPos = -1;
    let bestType: string | undefined;

    for (const pattern of typedPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(before)) !== null) {
        if (match.index > bestPos) {
          bestPos = match.index;
          bestType = normalizeTypeName(match[1]);
        }
      }
    }

    const assignRe = new RegExp(
      `\\blet\\s+${escaped}\\s*=\\s*([^\\n;]+)`,
      "g"
    );
    let assignMatch: RegExpExecArray | null;
    while ((assignMatch = assignRe.exec(before)) !== null) {
      if (assignMatch.index <= bestPos) {
        continue;
      }
      const rhs = assignMatch[1].trim();
      const inferred = this.inferExpressionType(rhs, activeNs);
      if (inferred) {
        bestPos = assignMatch.index;
        bestType = inferred;
      }
    }

    return bestType;
  }

  private inferExpressionType(
    rhs: string,
    activeNs: string | undefined
  ): string | undefined {
    if (rhs.startsWith('"') || rhs.startsWith('r"') || rhs.startsWith("r#")) {
      return "str";
    }
    if (rhs.startsWith('b"')) {
      return "[u8]";
    }
    if (rhs.startsWith("[")) {
      return "std.Vec";
    }
    if (rhs === "true" || rhs === "false") {
      return "bool";
    }

    const structLit = /^([A-Z][A-Za-z0-9_.]*)(?:<[^>\n]*>)?\s*\{/.exec(rhs);
    if (structLit) {
      return normalizeTypeName(structLit[1]);
    }

    const callMatch = /^([A-Za-z_][A-Za-z0-9_.]*)(?:<[^>\n]*>)?\s*\(/.exec(rhs);
    if (callMatch) {
      const callee = callMatch[1];
      const exactEntry = this.getByFullName(callee);
      if (exactEntry?.returnType) {
        return exactEntry.returnType;
      }
      const parts = callee.split(".");
      if (parts.length > 1) {
        const mappedHead = PRELUDE_TYPE_MAP[parts[0]];
        if (mappedHead) {
          const mappedEntry = this.getByFullName(
            `${mappedHead}.${parts.slice(1).join(".")}`
          );
          if (mappedEntry?.returnType) {
            return mappedEntry.returnType;
          }
        }
      }
      if (activeNs) {
        const nsEntry = this.getByFullName(`${activeNs}.${callee}`);
        if (nsEntry?.returnType) {
          return nsEntry.returnType;
        }
      }
      for (const root of new Set([
        ...this.workspaceRoots,
        ...this.localNamespaces,
      ])) {
        const wsEntry = this.getByFullName(`${root}.${callee}`);
        if (wsEntry?.returnType) {
          return wsEntry.returnType;
        }
      }
    }

    return undefined;
  }
}
