import { SymbolEntry, SymbolKindTag, normalizeTypeName } from "./sigIndex";

interface NamespaceSpan {
  offset: number;
  name: string;
}

const NAMESPACE_LINE_RE = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)/;
const ATTR_RE = /^@[A-Za-z_][A-Za-z0-9_.]*/;
const VIS_PREFIX_RE = /^(pub|priv)\s+/;
const MOD_PREFIX_RE = /^(?:linear|shareable|extern)\s+/;
const FN_DECL_RE = /^fn\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)/;
const ITEM_DECL_RE =
  /^(struct|enum|union|trait|service|layer|bundle|type|const)\s+([A-Za-z_][A-Za-z0-9_.]*)/;

function skipString(text: string, idx: number): number {
  const ch = text[idx];
  // Raw string r"..." or r#"..."#
  if (
    ch === "r" &&
    (idx === 0 || !/[A-Za-z0-9_]/.test(text[idx - 1])) &&
    (text[idx + 1] === '"' || text[idx + 1] === "#")
  ) {
    let hashes = 0;
    let j = idx + 1;
    while (text[j] === "#") {
      hashes++;
      j++;
    }
    if (text[j] === '"') {
      const closing = '"' + "#".repeat(hashes);
      const end = text.indexOf(closing, j + 1);
      return end === -1 ? text.length : end + closing.length;
    }
  }
  // Byte/C string b"..." / c"..."
  if (
    (ch === "b" || ch === "c") &&
    (idx === 0 || !/[A-Za-z0-9_]/.test(text[idx - 1])) &&
    text[idx + 1] === '"'
  ) {
    return skipQuoted(text, idx + 1, '"');
  }
  if (ch === '"') {
    return skipQuoted(text, idx, '"');
  }
  if (ch === "'") {
    return skipQuoted(text, idx, "'");
  }
  return idx;
}

function skipQuoted(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === quote) {
      return i + 1;
    }
    if (quote === "'" && text[i] === "\n") {
      return i;
    }
    i++;
  }
  return text.length;
}

function findMatching(
  text: string,
  openIdx: number,
  openCh: string,
  closeCh: string
): number {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function skipWhitespaceAndComments(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    break;
  }
  return i;
}

function skipLeadingAttributes(text: string, start: number): number {
  let i = skipWhitespaceAndComments(text, start);
  while (i < text.length && text[i] === "@") {
    const match = ATTR_RE.exec(text.slice(i));
    if (!match) {
      break;
    }
    i += match[0].length;
    if (text[i] === "(") {
      const close = findMatching(text, i, "(", ")");
      if (close === -1) {
        return text.length;
      }
      i = close + 1;
    }
    i = skipWhitespaceAndComments(text, i);
  }
  return i;
}

function extractFirstParamType(paramsText: string): string | undefined {
  const trimmed = paramsText.trim();
  if (!trimmed) {
    return undefined;
  }
  let depth = 0;
  let firstParam = trimmed;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      firstParam = trimmed.slice(0, i);
      break;
    }
  }
  const colonIdx = firstParam.indexOf(":");
  if (colonIdx === -1) {
    return undefined;
  }
  return normalizeTypeName(firstParam.slice(colonIdx + 1));
}

function extractReturnType(afterParams: string): string | undefined {
  const trimmed = afterParams.trim();
  if (!trimmed.startsWith("->")) {
    return undefined;
  }
  const raw = trimmed.slice(2).trim();
  const stopMatch = /\s+(?:needs|fails|from|requires|ensures|where|=)\b/.exec(
    raw
  );
  const retExpr = (stopMatch ? raw.slice(0, stopMatch.index) : raw).trim();
  if (!retExpr || retExpr === "()") {
    return undefined;
  }
  return normalizeTypeName(retExpr);
}

function shortName(fullName: string): string {
  const dotIdx = fullName.lastIndexOf(".");
  return dotIdx === -1 ? fullName : fullName.slice(dotIdx + 1);
}

function splitTopLevelBodyMembers(body: string): string[] {
  const members: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < body.length) {
    if (body[i] === "/" && body[i + 1] === "/") {
      if (depth === 0) {
        const piece = body.slice(start, i).trim();
        if (piece) {
          members.push(piece);
        }
      }
      const nl = body.indexOf("\n", i + 2);
      i = nl === -1 ? body.length : nl + 1;
      if (depth === 0) {
        start = i;
      }
      continue;
    }
    const afterStr = skipString(body, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    const ch = body[i];
    if (ch === "{" || ch === "(" || ch === "[" || ch === "<") {
      depth++;
    } else if (ch === "}" || ch === ")" || ch === "]" || ch === ">") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && (ch === "," || ch === "\n" || ch === ";")) {
      const piece = body.slice(start, i).trim();
      if (piece) {
        members.push(piece);
      }
      start = i + 1;
    }
    i++;
  }
  const tail = body.slice(start).trim();
  if (tail) {
    members.push(tail);
  }
  return members;
}

function collectNamespaces(text: string): NamespaceSpan[] {
  const spans: NamespaceSpan[] = [];
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    if (text[i] === "{") {
      depth++;
      i++;
      continue;
    }
    if (text[i] === "}") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth === 0 && (i === 0 || text[i - 1] === "\n")) {
      const lineEnd = text.indexOf("\n", i);
      const line = lineEnd === -1 ? text.slice(i) : text.slice(i, lineEnd);
      const nsMatch = NAMESPACE_LINE_RE.exec(line);
      if (nsMatch) {
        spans.push({ offset: i, name: nsMatch[1] });
      }
      i = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }
    i++;
  }
  return spans;
}

const TEST_DECL_RE = /^test\s+/;

function splitTopLevelParams(paramsText: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < paramsText.length) {
    if (paramsText[i] === "/" && paramsText[i + 1] === "/") {
      const nl = paramsText.indexOf("\n", i + 2);
      i = nl === -1 ? paramsText.length : nl + 1;
      continue;
    }
    const afterStr = skipString(paramsText, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    const ch = paramsText[i];
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      const piece = paramsText.slice(start, i).trim();
      if (piece) {
        parts.push(piece);
      }
      start = i + 1;
    }
    i++;
  }
  const tail = paramsText.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function parseParamEntries(paramsText: string): SymbolEntry[] {
  const entries: SymbolEntry[] = [];
  const seen = new Set<string>();
  for (const rawParam of splitTopLevelParams(paramsText)) {
    const cleaned = rawParam
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) {
      continue;
    }
    // Strip leading parameter attributes (e.g. `@ptr`) and ownership modifiers (`mut`, `move`).
    let rest = cleaned;
    while (rest.startsWith("@")) {
      const attrMatch = /^@[A-Za-z_][A-Za-z0-9_.]*(?:\([^)]*\))?\s+/.exec(rest);
      if (!attrMatch) {
        break;
      }
      rest = rest.slice(attrMatch[0].length);
    }
    const colonIdx = rest.indexOf(":");
    if (colonIdx === -1) {
      continue;
    }
    const lhs = rest.slice(0, colonIdx).trim();
    const rhs = rest.slice(colonIdx + 1).trim();
    const nameMatch = /^(?:(?:mut|move)\s+)*([A-Za-z_][A-Za-z0-9_]*)$/.exec(lhs);
    if (!nameMatch) {
      continue;
    }
    const name = nameMatch[1];
    if (name === "_" || seen.has(name)) {
      continue;
    }
    seen.add(name);
    entries.push({
      fullName: name,
      name,
      kind: "param",
      signature: cleaned,
      source: "local",
      returnType: normalizeTypeName(rhs.split("=")[0]),
    });
  }
  return entries;
}

function findFnBodyStart(text: string, afterParamsEnd: number): number {
  let sigEnd = afterParamsEnd;
  while (sigEnd < text.length) {
    if (text[sigEnd] === "/" && text[sigEnd + 1] === "/") {
      const nl = text.indexOf("\n", sigEnd + 2);
      sigEnd = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (text[sigEnd] === "\n") {
      const nextNonWs = skipWhitespaceAndComments(text, sigEnd + 1);
      const nextRest = text.slice(nextNonWs);
      if (!/^(?:->|needs|fails|from|requires|ensures|where|\{)/.test(nextRest)) {
        return -1;
      }
      sigEnd = nextNonWs;
      continue;
    }
    if (text[sigEnd] === "{") {
      const beforeBrace = text.slice(afterParamsEnd, sigEnd).trimEnd();
      if (/\b(?:needs|fails|from|ensures)$/.test(beforeBrace)) {
        const closeClause = findMatching(text, sigEnd, "{", "}");
        if (closeClause === -1) {
          return -1;
        }
        sigEnd = closeClause + 1;
        continue;
      }
      return sigEnd;
    }
    sigEnd++;
  }
  return -1;
}

const PATTERN_IGNORED_KEYWORDS = new Set([
  "true",
  "false",
  "self",
  "is",
  "if",
  "else",
  "match",
  "return",
  "break",
  "continue",
  "fail",
  "try",
  "catch",
  "mut",
  "move",
  "let",
  "for",
  "in",
  "while",
  "loop",
]);

function splitTopLevelBy(text: string, sep: (ch: string) => boolean): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    const ch = text[i];
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && sep(ch)) {
      const piece = text.slice(start, i).trim();
      if (piece) {
        parts.push(piece);
      }
      start = i + 1;
    }
    i++;
  }
  const tail = text.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function parsePatternBindings(
  rawPattern: string,
  kind: "param" | "variable",
  typeHint?: string
): SymbolEntry[] {
  const entries: SymbolEntry[] = [];
  const seen = new Set<string>();

  const pushBinding = (name: string, sig: string, returnType?: string) => {
    if (
      name === "_" ||
      seen.has(name) ||
      PATTERN_IGNORED_KEYWORDS.has(name)
    ) {
      return;
    }
    seen.add(name);
    entries.push({
      fullName: name,
      name,
      kind,
      signature: sig,
      source: "local",
      returnType,
    });
  };

  const visit = (pat: string, inheritedType?: string) => {
    let s = pat.replace(/\/\/[^\n]*/g, "").trim();
    if (!s || s === "_" || s === "..") {
      return;
    }
    // Strip leading attributes and ownership modifiers.
    while (s.startsWith("@")) {
      const am = /^@[A-Za-z_][A-Za-z0-9_.]*(?:\([^)]*\))?\s+/.exec(s);
      if (!am) {
        break;
      }
      s = s.slice(am[0].length).trim();
    }
    s = s.replace(/^(?:(?:mut|move)\s+)+/, "").trim();
    if (!s || s === "_" || s === "..") {
      return;
    }

    // Or-patterns: inspect the first alternative so we don't duplicate or break.
    const orParts = splitTopLevelBy(s, (ch) => ch === "|");
    if (orParts.length > 1) {
      for (const alt of orParts) {
        visit(alt, inheritedType);
      }
      return;
    }

    // Tuple pattern `(a, b)`
    if (s.startsWith("(") && findMatching(s, 0, "(", ")") === s.length - 1) {
      for (const item of splitTopLevelBy(s.slice(1, -1), (ch) => ch === ",")) {
        visit(item);
      }
      return;
    }

    // Struct / enum struct-variant pattern `Foo { a, b: c, .. }` or `.Note { tag, score: s }`
    const braceIdx = s.indexOf("{");
    if (braceIdx !== -1 && findMatching(s, braceIdx, "{", "}") === s.length - 1) {
      const body = s.slice(braceIdx + 1, -1);
      for (const field of splitTopLevelBy(body, (ch) => ch === "," || ch === "\n")) {
        const trimmedField = field.trim();
        if (!trimmedField || trimmedField === "..") {
          continue;
        }
        const colonIdx = trimmedField.indexOf(":");
        if (colonIdx !== -1) {
          visit(trimmedField.slice(colonIdx + 1));
        } else {
          visit(trimmedField);
        }
      }
      return;
    }

    // Tuple-variant pattern `.Some(v)`, `Option.Some(v)`, `Shape.Pt(x, y)`
    const parenIdx = s.indexOf("(");
    if (parenIdx !== -1 && findMatching(s, parenIdx, "(", ")") === s.length - 1) {
      const inner = s.slice(parenIdx + 1, -1);
      for (const item of splitTopLevelBy(inner, (ch) => ch === ",")) {
        visit(item);
      }
      return;
    }

    // Plain lowercase identifier binding (ignore UpperCamel variants, dotted paths, literals).
    if (/^[a-z_][A-Za-z0-9_]*$/.test(s)) {
      const label = kind === "param" ? "param" : "let";
      const sig = inheritedType ? `${s}: ${inheritedType}` : `${label} ${s}`;
      pushBinding(s, sig, inheritedType);
    }
  };

  visit(rawPattern, typeHint);
  return entries;
}

function parseClosureHeaderParams(
  text: string,
  openBraceIdx: number
): SymbolEntry[] {
  let i = skipWhitespaceAndComments(text, openBraceIdx + 1);
  if (i >= text.length) {
    return [];
  }
  // Scan until `=>` at depth 0 on the header before any statement break or nested `{`.
  let depth = 0;
  let arrowIdx = -1;
  while (i < text.length) {
    if (text[i] === "/" && text[i + 1] === "/") {
      break;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    const ch = text[i];
    if (ch === "(" || ch === "<" || ch === "[") {
      depth++;
    } else if (ch === ")" || ch === ">" || ch === "]") {
      if (depth === 0) {
        return [];
      }
      depth--;
    } else if (depth === 0) {
      if (ch === "=" && text[i + 1] === ">") {
        arrowIdx = i;
        break;
      }
      if (ch === "{" || ch === "}" || ch === ";" || ch === "\n") {
        return [];
      }
    }
    i++;
  }
  if (arrowIdx === -1) {
    return [];
  }
  let header = text.slice(openBraceIdx + 1, arrowIdx).trim();
  if (!header) {
    return [];
  }
  // Strip optional return type annotation `-> R` in `{ (a: T, b: T) -> R => ... }`.
  if (header.startsWith("(")) {
    const closeParen = findMatching(header, 0, "(", ")");
    if (closeParen !== -1) {
      header = header.slice(1, closeParen).trim();
    }
  }
  const hasColon = header.includes(":");
  if (hasColon) {
    return parseParamEntries(header);
  }
  const entries: SymbolEntry[] = [];
  for (const part of splitTopLevelBy(header, (ch) => ch === ",")) {
    entries.push(...parsePatternBindings(part, "param"));
  }
  return entries;
}

function findPrevKeyword(text: string, idx: number): string | undefined {
  let end = idx - 1;
  while (end >= 0 && /\s/.test(text[end])) {
    end--;
  }
  let start = end;
  while (start >= 0 && /[A-Za-z0-9_]/.test(text[start])) {
    start--;
  }
  if (end < 0 || start === end) {
    return undefined;
  }
  return text.slice(start + 1, end + 1);
}

function parseLetStatementBindings(stmt: string): SymbolEntry[] {
  const afterLet = stmt.replace(/^let\s+/, "").trim();
  // Find top-level `=` (not `==`, `!=`, `<=`, `>=`, `=>`).
  let depth = 0;
  let eqIdx = -1;
  for (let i = 0; i < afterLet.length; i++) {
    const ch = afterLet[i];
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (
      depth === 0 &&
      ch === "=" &&
      afterLet[i - 1] !== "!" &&
      afterLet[i - 1] !== "<" &&
      afterLet[i - 1] !== ">" &&
      afterLet[i + 1] !== "=" &&
      afterLet[i + 1] !== ">"
    ) {
      eqIdx = i;
      break;
    }
  }
  if (eqIdx === -1) {
    return [];
  }
  let lhs = afterLet.slice(0, eqIdx).trim();
  let typeHint: string | undefined;
  // Simple typed binding `let x: Type = ...`
  const simpleTyped = /^(?:(?:mut|move)\s+)?([a-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/.exec(
    lhs
  );
  if (simpleTyped) {
    lhs = simpleTyped[1];
    typeHint = normalizeTypeName(simpleTyped[2]);
  }
  return parsePatternBindings(lhs, "variable", typeHint);
}

interface ScopeFrame {
  entries: SymbolEntry[];
  isArms: boolean;
  armEntries: SymbolEntry[];
}

function collectBindingsInRange(
  text: string,
  bodyStart: number,
  offset: number,
  initialEntries: SymbolEntry[]
): SymbolEntry[] {
  const scopes: ScopeFrame[] = [
    { entries: [...initialEntries], isArms: false, armEntries: [] },
  ];
  let pendingEntries: SymbolEntry[] = [];
  let pendingIsArms = false;
  let i = bodyStart + 1;
  let lineStart = true;

  const currentScope = () => scopes[scopes.length - 1];

  while (i < offset && i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      if (nl === -1 || nl >= offset) {
        break;
      }
      i = nl + 1;
      lineStart = true;
      continue;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      if (afterStr > offset) {
        break;
      }
      i = afterStr;
      lineStart = false;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      if (currentScope().isArms && ch === "\n") {
        // Keep armEntries until `,` or `}` closes the arm.
      }
      i++;
      lineStart = true;
      continue;
    }
    if (ch === ",") {
      const top = currentScope();
      if (top.isArms) {
        top.armEntries = [];
      }
      i++;
      lineStart = true;
      continue;
    }
    if (ch === "{") {
      const top = currentScope();
      const inherited = pendingEntries.length > 0
        ? pendingEntries
        : top.isArms
          ? top.armEntries
          : [];
      const closureParams = pendingIsArms
        ? []
        : parseClosureHeaderParams(text, i);
      scopes.push({
        entries: [...inherited, ...closureParams],
        isArms: pendingIsArms,
        armEntries: [],
      });
      pendingEntries = [];
      pendingIsArms = false;
      i++;
      lineStart = true;
      continue;
    }
    if (ch === "}") {
      if (scopes.length > 1) {
        scopes.pop();
      }
      pendingEntries = [];
      pendingIsArms = false;
      i++;
      lineStart = true;
      continue;
    }

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (lineStart || /[=({,;]/.test(text[i - 1])) {
      const rest = text.slice(i, offset);

      // `let <pat> = <rhs>` — only commit once the statement line ends before `offset`.
      if (/^let\s+/.test(rest)) {
        const stmtEnd = (() => {
          let depth = 0;
          let j = i;
          while (j < text.length) {
            if (text[j] === "/" && text[j + 1] === "/") {
              return j;
            }
            const nextStr = skipString(text, j);
            if (nextStr > j) {
              j = nextStr;
              continue;
            }
            const c = text[j];
            if (c === "(" || c === "[" || c === "{" || c === "<") {
              depth++;
            } else if (c === ")" || c === "]" || c === "}" || c === ">") {
              depth = Math.max(0, depth - 1);
            } else if (depth === 0 && (c === "\n" || c === ";")) {
              return j;
            }
            j++;
          }
          return text.length;
        })();
        if (stmtEnd < offset) {
          const stmt = text.slice(i, stmtEnd).trim();
          currentScope().entries.push(...parseLetStatementBindings(stmt));
          i = stmtEnd + 1;
          lineStart = true;
          continue;
        }
      }

      // `for <pat> in ... {`
      if (/^for\s+/.test(rest)) {
        const forMatch = /^for\s+([\s\S]+?)\s+in\b/.exec(rest);
        if (forMatch) {
          pendingEntries = parsePatternBindings(forMatch[1], "variable");
          pendingIsArms = false;
          i += forMatch[0].length;
          lineStart = false;
          continue;
        }
      }

      // `loop (i: u64 = 0, acc: u64 = 0) {`
      if (/^loop\s*\(/.test(rest)) {
        const openParen = text.indexOf("(", i);
        const closeParen =
          openParen !== -1 ? findMatching(text, openParen, "(", ")") : -1;
        if (closeParen !== -1 && closeParen < offset) {
          pendingEntries = parseParamEntries(
            text.slice(openParen + 1, closeParen)
          );
          pendingIsArms = false;
          i = closeParen + 1;
          lineStart = false;
          continue;
        }
      }

      // `match <expr> {` or `catch {` — mark the next `{` as arm scope.
      if (/^(?:match\b|catch\s*\{)/.test(rest)) {
        const prev = findPrevKeyword(text, i);
        if (prev !== "fn") {
          pendingIsArms = true;
          pendingEntries = [];
        }
      }

      // `<pat> => ...` inside a `match`/`catch` arm scope.
      if (currentScope().isArms) {
        let depth = 0;
        let arrowIdx = -1;
        let j = i;
        while (j < text.length && j < offset) {
          if (text[j] === "/" && text[j + 1] === "/") {
            break;
          }
          const nextStr = skipString(text, j);
          if (nextStr > j) {
            j = nextStr;
            continue;
          }
          const c = text[j];
          // Do not treat `<`/`>` comparisons inside guards (`if matched > 0`) as brackets.
          if (c === "(" || c === "[" || c === "{") {
            depth++;
          } else if (c === ")" || c === "]" || c === "}") {
            if (depth === 0) {
              break;
            }
            depth--;
          } else if (depth === 0) {
            if (c === "=" && text[j + 1] === ">") {
              arrowIdx = j;
              break;
            }
            if (c === "," || c === "\n" || c === ";") {
              break;
            }
          }
          j++;
        }
        if (arrowIdx !== -1) {
          let pat = text.slice(i, arrowIdx).trim();
          // Strip guard `if cond` inside match arm header.
          const guardMatch = /\s+if\s+/.exec(pat);
          if (guardMatch) {
            pat = pat.slice(0, guardMatch.index).trim();
          }
          currentScope().armEntries = parsePatternBindings(pat, "variable");
          i = arrowIdx + 2;
          lineStart = false;
          continue;
        }
      }
    }

    // `if/while x is <pat> {`
    if (
      text[i] === "i" &&
      text[i + 1] === "s" &&
      (i === 0 || !/[A-Za-z0-9_]/.test(text[i - 1])) &&
      i + 2 < text.length &&
      /\s/.test(text[i + 2])
    ) {
      let j = i + 2;
      let depth = 0;
      while (j < offset && j < text.length) {
        const nextStr = skipString(text, j);
        if (nextStr > j) {
          j = nextStr;
          continue;
        }
        const c = text[j];
        if (c === "(" || c === "[" || c === "<") {
          depth++;
        } else if (c === ")" || c === "]" || c === ">") {
          depth = Math.max(0, depth - 1);
        } else if (c === "{" && depth === 0) {
          break;
        } else if (depth === 0 && (c === "&" || c === "\n" || c === ";")) {
          if (c === "&" && text[j + 1] === "&") {
            break;
          }
          if (c !== "&") {
            break;
          }
        }
        j++;
      }
      const pat = text.slice(i + 2, j).trim();
      const bound = parsePatternBindings(pat, "variable");
      if (bound.length > 0) {
        pendingEntries = [...pendingEntries, ...bound];
      }
      i = j;
      lineStart = false;
      continue;
    }

    lineStart = false;
    i++;
  }

  // Return innermost-first so shadowed bindings take precedence.
  const result: SymbolEntry[] = [];
  const seen = new Set<string>();
  for (let s = scopes.length - 1; s >= 0; s--) {
    const scope = scopes[s];
    const pools = scope.isArms ? [scope.armEntries, scope.entries] : [scope.entries];
    for (const pool of pools) {
      for (let k = pool.length - 1; k >= 0; k--) {
        const entry = pool[k];
        if (!seen.has(entry.name)) {
          seen.add(entry.name);
          result.push(entry);
        }
      }
    }
  }
  return result;
}

function findEnclosingCallable(
  text: string,
  offset: number
): { bodyStart: number; closeBody: number; params: SymbolEntry[] } | undefined {
  let depth = 0;
  let i = 0;

  while (i < text.length && i <= offset) {
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    if (text[i] === "{") {
      depth++;
      i++;
      continue;
    }
    if (text[i] === "}") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth > 0 || (i > 0 && text[i - 1] !== "\n")) {
      i++;
      continue;
    }

    const lineEnd = text.indexOf("\n", i);
    let cursor = skipLeadingAttributes(text, i);
    if (cursor >= text.length || text[cursor] === "{") {
      i = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }

    let rest = text.slice(cursor);
    const visMatch = VIS_PREFIX_RE.exec(rest);
    if (visMatch) {
      cursor += visMatch[0].length;
      rest = text.slice(cursor);
    }
    let modMatch: RegExpExecArray | null;
    while ((modMatch = MOD_PREFIX_RE.exec(rest)) !== null) {
      cursor += modMatch[0].length;
      rest = text.slice(cursor);
    }

    let p = -1;
    const fnMatch = FN_DECL_RE.exec(rest);
    if (fnMatch) {
      p = cursor + fnMatch[0].length;
      while (p < text.length && /\s/.test(text[p])) {
        p++;
      }
      if (text[p] === "<") {
        const closeGen = findMatching(text, p, "<", ">");
        if (closeGen !== -1) {
          p = closeGen + 1;
        }
      }
    } else if (TEST_DECL_RE.test(rest)) {
      p = cursor + "test".length;
      while (p < text.length && /\s/.test(text[p])) {
        p++;
      }
      if (text[p] === '"') {
        p = skipQuoted(text, p, '"');
      }
    }

    if (p !== -1) {
      while (p < text.length && /\s/.test(text[p])) {
        p++;
      }
      if (text[p] === "(") {
        const closeParen = findMatching(text, p, "(", ")");
        if (closeParen !== -1) {
          const paramsText = text.slice(p + 1, closeParen);
          const params = parseParamEntries(paramsText);
          // Also check if cursor is inside an `ensures { r => ... }` clause.
          const ensuresMatch = /\bensures\s*\{/.exec(
            text.slice(closeParen + 1, Math.min(text.length, offset + 1))
          );
          if (ensuresMatch) {
            const ensuresOpen =
              closeParen + 1 + ensuresMatch.index + ensuresMatch[0].length - 1;
            const ensuresClose = findMatching(text, ensuresOpen, "{", "}");
            if (
              offset > ensuresOpen &&
              (ensuresClose === -1 || offset <= ensuresClose)
            ) {
              return { bodyStart: ensuresOpen, closeBody: ensuresClose, params };
            }
          }
          const bodyStart = findFnBodyStart(text, closeParen + 1);
          if (bodyStart !== -1) {
            const closeBody = findMatching(text, bodyStart, "{", "}");
            if (offset > bodyStart && (closeBody === -1 || offset <= closeBody)) {
              return { bodyStart, closeBody, params };
            }
            i = closeBody === -1 ? text.length : closeBody + 1;
            continue;
          }
        }
      } else if (TEST_DECL_RE.test(rest) && text[p] === "{") {
        // Parameterless `test "name" { ... }` still supports local `let`/closure bindings.
        const closeBody = findMatching(text, p, "{", "}");
        if (offset > p && (closeBody === -1 || offset <= closeBody)) {
          return { bodyStart: p, closeBody, params: [] };
        }
        i = closeBody === -1 ? text.length : closeBody + 1;
        continue;
      }
    }

    i = lineEnd === -1 ? text.length : lineEnd + 1;
  }

  return undefined;
}

/**
 * Returns parameters of the enclosing top-level `fn` or `test` declaration when
 * `offset` is inside its `{ ... }` body (including unclosed bodies while typing).
 */
export function getLocalParameters(
  text: string,
  offset: number
): SymbolEntry[] {
  return findEnclosingCallable(text, offset)?.params ?? [];
}

/**
 * Returns all in-scope local bindings visible at `offset` inside an enclosing
 * `fn` or `test` body: parameters, `let` bindings (including tuple, struct, and
 * `let ... else` destructuring), `for`/`loop` bindings, closure parameters,
 * `if`/`while ... is` bindings, `match`/`catch` arm bindings, and `ensures`
 * closure parameters.
 */
export function getLocalBindings(
  text: string,
  offset: number
): SymbolEntry[] {
  const callable = findEnclosingCallable(text, offset);
  if (!callable) {
    return [];
  }
  return collectBindingsInRange(
    text,
    callable.bodyStart,
    offset,
    callable.params
  );
}

/**
 * Returns the active `namespace` declaration at `offset` (or `undefined` when
 * none precedes it). Matches Blood's rule that a namespace runs until the next
 * `namespace` or end of file.
 */
export function getActiveNamespace(
  text: string,
  offset: number
): string | undefined {
  let active: string | undefined;
  for (const span of collectNamespaces(text)) {
    if (span.offset <= offset) {
      active = span.name;
    } else {
      break;
    }
  }
  return active;
}

/**
 * Parses top-level Blood declarations from a source file (including unsaved or
 * partially edited buffers) for same-namespace and cross-namespace completion.
 */
export function parseBloodSource(
  text: string,
  filePath: string
): SymbolEntry[] {
  const entries: SymbolEntry[] = [];
  let currentNamespace: string | undefined;
  let depth = 0;
  let i = 0;

  while (i < text.length) {
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    const afterStr = skipString(text, i);
    if (afterStr > i) {
      i = afterStr;
      continue;
    }
    if (text[i] === "{") {
      depth++;
      i++;
      continue;
    }
    if (text[i] === "}") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth > 0 || (i > 0 && text[i - 1] !== "\n")) {
      i++;
      continue;
    }

    const lineEnd = text.indexOf("\n", i);
    const rawLine = lineEnd === -1 ? text.slice(i) : text.slice(i, lineEnd);
    const nsMatch = NAMESPACE_LINE_RE.exec(rawLine);
    if (nsMatch) {
      currentNamespace = nsMatch[1];
      i = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }

    let cursor = skipLeadingAttributes(text, i);
    if (cursor >= text.length || text[cursor] === "{") {
      i = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }

    let rest = text.slice(cursor);
    let visibility: "pub" | "priv" = "pub";
    const visMatch = VIS_PREFIX_RE.exec(rest);
    if (visMatch) {
      visibility = visMatch[1] as "pub" | "priv";
      cursor += visMatch[0].length;
      rest = text.slice(cursor);
    }

    let modPrefix = "";
    let modMatch: RegExpExecArray | null;
    while ((modMatch = MOD_PREFIX_RE.exec(rest)) !== null) {
      modPrefix += modMatch[0];
      cursor += modMatch[0].length;
      rest = text.slice(cursor);
    }

    const fnMatch = FN_DECL_RE.exec(rest);
    if (fnMatch) {
      const declName = fnMatch[1];
      let p = cursor + fnMatch[0].length;
      while (p < text.length && /\s/.test(text[p])) {
        p++;
      }
      if (text[p] === "<") {
        const closeGen = findMatching(text, p, "<", ">");
        if (closeGen !== -1) {
          p = closeGen + 1;
        }
      }
      while (p < text.length && /\s/.test(text[p])) {
        p++;
      }

      let paramsText = "";
      let afterParamsEnd = p;
      if (text[p] === "(") {
        const closeParen = findMatching(text, p, "(", ")");
        if (closeParen !== -1) {
          paramsText = text.slice(p + 1, closeParen);
          afterParamsEnd = closeParen + 1;
        }
      }

      // Skip `needs { ... }`, `fails { ... }`, `from { ... }`, and `ensures { ... }`
      // clause braces before locating the function body `{`.
      let sigEnd = afterParamsEnd;
      let bodyStart = -1;
      while (sigEnd < text.length) {
        if (text[sigEnd] === "/" && text[sigEnd + 1] === "/") {
          break;
        }
        if (text[sigEnd] === "\n" && bodyStart === -1) {
          const nextNonWs = skipWhitespaceAndComments(text, sigEnd + 1);
          const nextRest = text.slice(nextNonWs);
          if (!/^(?:->|needs|fails|from|requires|ensures|where|\{)/.test(nextRest)) {
            break;
          }
          sigEnd = nextNonWs;
          continue;
        }
        if (text[sigEnd] === "{") {
          const beforeBrace = text.slice(afterParamsEnd, sigEnd).trimEnd();
          if (/\b(?:needs|fails|from|ensures)$/.test(beforeBrace)) {
            const closeClause = findMatching(text, sigEnd, "{", "}");
            if (closeClause === -1) {
              sigEnd = text.length;
              break;
            }
            sigEnd = closeClause + 1;
            continue;
          }
          bodyStart = sigEnd;
          break;
        }
        sigEnd++;
      }
      const afterParams = text
        .slice(afterParamsEnd, sigEnd)
        .replace(/\s+/g, " ")
        .trim();
      const firstParamType = extractFirstParamType(paramsText);
      const returnType = extractReturnType(afterParams);
      const fullName = currentNamespace
        ? `${currentNamespace}.${declName}`
        : declName;
      const compactParams = paramsText.replace(/\s+/g, " ").trim();
      const sigPrefix = visMatch ? `${visibility} ${modPrefix}` : modPrefix;
      const signature = `${sigPrefix}fn ${declName}(${compactParams})${
        afterParams ? ` ${afterParams}` : ""
      }`;

      entries.push({
        fullName,
        name: shortName(fullName),
        kind: "fn",
        signature,
        source: "local",
        visibility,
        filePath,
        namespace: currentNamespace,
        firstParamType,
        returnType,
      });

      if (bodyStart !== -1) {
        const closeBody = findMatching(text, bodyStart, "{", "}");
        i = closeBody === -1 ? text.length : closeBody + 1;
      } else {
        i = lineEnd === -1 ? text.length : Math.max(lineEnd + 1, sigEnd);
      }
      continue;
    }

    const itemMatch = ITEM_DECL_RE.exec(rest);
    if (itemMatch) {
      const kind = itemMatch[1] as SymbolKindTag;
      const declName = itemMatch[2];
      const fullName = currentNamespace
        ? `${currentNamespace}.${declName}`
        : declName;
      const sigPrefix = visMatch ? `${visibility} ${modPrefix}` : modPrefix;

      let p = cursor + itemMatch[0].length;
      while (p < text.length && text[p] !== "{" && text[p] !== "\n") {
        p++;
      }

      let signature = `${sigPrefix}${kind} ${declName}`;
      let returnType: string | undefined;
      if (kind === "const" || kind === "type") {
        const headerLine = text
          .slice(cursor, text.indexOf("\n", cursor) === -1 ? text.length : text.indexOf("\n", cursor))
          .split("//")[0]
          .trim();
        signature = `${visMatch ? `${visibility} ` : ""}${modPrefix}${headerLine}`;
        if (kind === "const") {
          const cm = /:\s*([^=]+)(?:=|$)/.exec(headerLine);
          if (cm) {
            returnType = normalizeTypeName(cm[1]);
          }
        }
      }

      entries.push({
        fullName,
        name: shortName(fullName),
        kind,
        signature,
        source: "local",
        visibility,
        filePath,
        namespace: currentNamespace,
        returnType,
      });

      if (
        (kind === "struct" || kind === "enum" || kind === "union") &&
        text[p] === "{"
      ) {
        const closeBody = findMatching(text, p, "{", "}");
        if (closeBody !== -1) {
          const body = text.slice(p + 1, closeBody);
          for (const rawMember of splitTopLevelBodyMembers(body)) {
            if (kind === "enum") {
              const vm = /^([A-Z][A-Za-z0-9_]*)/.exec(rawMember);
              if (vm) {
                entries.push({
                  fullName: `${fullName}.${vm[1]}`,
                  name: vm[1],
                  kind: "enumMember",
                  signature: `${declName}.${rawMember}`,
                  source: "local",
                  visibility,
                  filePath,
                  namespace: currentNamespace,
                });
              }
            } else {
              const fm = /^(?:(pub|priv)\s+)?([a-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/.exec(
                rawMember
              );
              if (fm) {
                const fieldVis = (fm[1] as "pub" | "priv" | undefined) ?? "pub";
                const fieldType = normalizeTypeName(fm[3].split("=")[0]);
                entries.push({
                  fullName: `${fullName}.${fm[2]}`,
                  name: fm[2],
                  kind: "field",
                  signature: `${fm[2]}: ${fm[3].trim()}`,
                  source: "local",
                  visibility: fieldVis,
                  filePath,
                  namespace: currentNamespace,
                  returnType: fieldType,
                });
              }
            }
          }
          i = closeBody + 1;
          continue;
        }
      } else if (text[p] === "{") {
        const closeBody = findMatching(text, p, "{", "}");
        i = closeBody === -1 ? text.length : closeBody + 1;
        continue;
      }

      i = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }

    i = lineEnd === -1 ? text.length : lineEnd + 1;
  }

  return entries;
}
