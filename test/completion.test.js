const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveServerCommand } = require("../out/config");
const {
  BLOOD_ATTRIBUTE_ITEMS,
  BLOOD_LANGUAGE_ITEMS,
  findAttributeStart,
} = require("../out/languageItems");
const {
  SymbolIndex,
  extractDotPrefix,
  findSkillDir,
  getLineContext,
  isInCommentOrString,
  parseMapJson,
  parseSigFile,
} = require("../out/sigIndex");
const {
  getActiveNamespace,
  getLocalBindings,
  getLocalParameters,
  parseBloodSource,
} = require("../out/sourceParser");

describe("sigIndex and dot completion", () => {
  it("provides deduplicated Blood keywords, primitive types, prelude types, and attributes", () => {
    const labels = BLOOD_LANGUAGE_ITEMS.map((item) => item.label);
    assert.equal(new Set(labels).size, labels.length, "Duplicate language item label");

    for (const token of [
      "pub",
      "priv",
      "fn",
      "if",
      "else",
      "match",
      "for",
      "while",
      "loop",
      "let",
      "const",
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
      "mut",
      "move",
      "view",
      "linear",
      "shareable",
      "true",
      "false",
      "self",
      "Self",
      "u8",
      "u16",
      "u32",
      "u64",
      "i8",
      "i16",
      "i32",
      "i64",
      "f16",
      "f32",
      "f64",
      "bool",
      "str",
      "buf",
      "simd",
      "NoError",
      "Vec",
      "Option",
      "Result",
      "Map",
      "Set",
    ]) {
      assert.ok(labels.includes(token), `Missing language completion: ${token}`);
    }

    const attrLabels = BLOOD_ATTRIBUTE_ITEMS.map((item) => item.label);
    assert.equal(new Set(attrLabels).size, attrLabels.length, "Duplicate attribute label");
    for (const attr of ["@derive", "@repr", "@align", "@export", "@tag", "@ptr"]) {
      assert.ok(attrLabels.includes(attr), `Missing attribute completion: ${attr}`);
    }

    assert.equal(findAttributeStart("@"), 0);
    assert.equal(findAttributeStart("  @de"), 2);
    assert.equal(findAttributeStart("(@ex"), 1);
    assert.equal(findAttributeStart("foo@bar"), -1);
    assert.equal(findAttributeStart("@derive(Copy)"), -1);

    assert.equal(isInCommentOrString("// pub"), true);
    assert.equal(isInCommentOrString('let s = "pub'), true);
    assert.equal(isInCommentOrString('let s = "a"; pub'), false);
    assert.equal(isInCommentOrString("pub fn"), false);
  });

  it("completes same-namespace, cross-namespace, priv, and effectful Blood source declarations", () => {
    const coreFile = "/ws/src/core.blood";
    const coreSrc = [
      "namespace nsdemo.core",
      "@derive(Copy)",
      "pub struct User {",
      "    name: str",
      "    age: u64 = 0",
      "}",
      "pub enum Role { Admin, Guest { id: u64 } }",
      "pub fn User.greet(u: User) -> str { u.name }",
      "pub fn make_user(name: str) -> User needs { std.sys.Clock } fails { std.Malformed } {",
      "    User { name, age: 0 }",
      "}",
      "priv fn internal_helper() -> u64 { 1 }",
      "pub fn caller() -> str {",
      "    let u = make_user(\"a\")",
      "    ",
      "}",
      "",
    ].join("\n");

    const netFile = "/ws/src/net.blood";
    const netSrc = [
      "namespace nsdemo.net",
      "pub fn fetch_user() -> nsdemo.core.User {",
      "    nsdemo.core.make_user(\"b\")",
      "}",
      "priv fn net_secret() -> u64 { 9 }",
      "namespace nsdemo.extra",
      "pub fn ping() -> bool { true }",
      "",
    ].join("\n");

    const index = new SymbolIndex();
    index.setFileEntries(coreFile, parseBloodSource(coreSrc, coreFile));
    index.setFileEntries(netFile, parseBloodSource(netSrc, netFile));

    // Active namespace tracks multiple namespace blocks in one file.
    assert.equal(getActiveNamespace(netSrc, netSrc.indexOf("fetch_user")), "nsdemo.net");
    assert.equal(getActiveNamespace(netSrc, netSrc.indexOf("ping")), "nsdemo.extra");

    // Same-namespace bare completions include pub, priv, types, and forward-defined functions.
    const coreCursor = coreSrc.indexOf("    \n}");
    const coreBare = index.getBareCompletions(coreSrc, coreCursor, coreFile);
    const sameNames = coreBare.sameNamespace.map((e) => e.name);
    assert.ok(sameNames.includes("make_user"));
    assert.ok(sameNames.includes("internal_helper"));
    assert.ok(sameNames.includes("User"));
    assert.ok(sameNames.includes("Role"));
    assert.ok(!sameNames.includes("greet"));

    // Cross-namespace bare completions expose qualified public top-level items only.
    const crossNames = coreBare.crossNamespace.map((e) => e.fullName);
    assert.ok(crossNames.includes("nsdemo.net.fetch_user"));
    assert.ok(crossNames.includes("nsdemo.extra.ping"));
    assert.ok(!crossNames.includes("nsdemo.net.net_secret"));
    assert.ok(!crossNames.includes("nsdemo.core.User.greet"));
    assert.ok(!crossNames.includes("nsdemo.core.make_user"));

    // Cross-namespace dot completion traverses custom namespaces and respects priv visibility.
    const rootChildren = index.lookupAfterDot("nsdemo", netSrc, 0, netFile).entries.map((e) => e.name);
    assert.deepEqual(rootChildren, ["core", "extra", "net"]);

    const coreFromNet = index.lookupAfterDot("nsdemo.core", netSrc, 0, netFile).entries.map((e) => e.name);
    assert.ok(coreFromNet.includes("make_user"));
    assert.ok(coreFromNet.includes("User"));
    assert.ok(!coreFromNet.includes("internal_helper"));

    const coreFromSelf = index.lookupAfterDot("nsdemo.core", coreSrc, 0, coreFile).entries.map((e) => e.name);
    assert.ok(coreFromSelf.includes("internal_helper"));

    // Bare type & enum dot access inside the active namespace.
    const userStatic = index.lookupAfterDot("User", coreSrc, coreCursor, coreFile).entries.map((e) => e.name);
    assert.deepEqual(userStatic, ["age", "greet", "name"]);

    const roleVariants = index.lookupAfterDot("Role", coreSrc, coreCursor, coreFile).entries.map((e) => e.name);
    assert.deepEqual(roleVariants, ["Admin", "Guest"]);

    // Local receiver inference across same-namespace `needs`/`fails` function and cross-namespace call.
    const coreDotSrc = coreSrc.replace("    \n}", "    u.\n}");
    const coreDotMembers = index
      .lookupAfterDot("u", coreDotSrc, coreDotSrc.indexOf("u.") + 2, coreFile)
      .entries.map((e) => e.name);
    assert.deepEqual(coreDotMembers, ["age", "greet", "name"]);

    const crossRecvSrc = "namespace nsdemo.extra\npub fn run() {\n    let u = nsdemo.net.fetch_user()\n    u.\n}";
    const crossRecvMembers = index
      .lookupAfterDot("u", crossRecvSrc, crossRecvSrc.indexOf("u.") + 2, netFile)
      .entries.map((e) => e.name);
    assert.deepEqual(crossRecvMembers, ["age", "greet", "name"]);
  });

  it("completes enclosing function and test parameters only inside their body", () => {
    const src = [
      "namespace demo",
      "pub fn compute<T>(",
      "    mut buf: std.bytes.Bytes,",
      "    move payload: Vec<u8>,",
      "    @ptr raw: [u8],",
      "    cb: (inner_a: T, inner_b: u64) -> u64,",
      "    _: u64,",
      ") -> u64 needs { std.sys.Clock } fails { std.Malformed } {",
      "    let x = 1",
      "    ",
      "}",
      "pub fn other(alpha: u64) -> u64 {",
      "    alpha",
      "}",
      'test "seeded" (seed: u64, mut tape: std.Tape) {',
      "    ",
      "}",
      "pub fn wip(first_arg: str, second_arg: i64) -> i64 {",
      "    fi",
    ].join("\n");

    const computeBodyOffset = src.indexOf("    \n}");
    const computeParams = getLocalParameters(src, computeBodyOffset).map((p) => p.name);
    assert.deepEqual(computeParams, ["buf", "payload", "raw", "cb"]);

    // Parameters must not leak into sibling functions or top-level scope.
    const otherBodyOffset = src.indexOf("    alpha") + 4;
    const otherParams = getLocalParameters(src, otherBodyOffset).map((p) => p.name);
    assert.deepEqual(otherParams, ["alpha"]);

    const topLevelOffset = src.indexOf("pub fn other");
    assert.deepEqual(getLocalParameters(src, topLevelOffset), []);

    // Parameterized test blocks expose their parameters inside the body.
    const testBodyOffset = src.indexOf("    \n}\npub fn wip");
    const testParams = getLocalParameters(src, testBodyOffset).map((p) => p.name);
    assert.deepEqual(testParams, ["seed", "tape"]);

    // Unclosed function body while typing still completes parameters.
    const wipOffset = src.length;
    const wipParams = getLocalParameters(src, wipOffset).map((p) => p.name);
    assert.deepEqual(wipParams, ["first_arg", "second_arg"]);
  });

  it("completes scoped let variables, destructuring, loops, closures, and pattern arms", () => {
    const src = [
      "namespace demo",
      "pub fn process(input: Vec<u64>, opt: Option<u64>) -> u64 {",
      "    let total: u64 = 0",
      "    let (left, right) = (1, 2)",
      "    let Point { x, y: py, .. } = origin()",
      "    let .Some(unwrapped) = opt else { return 0 }",
      "    for item in input {",
      "        let doubled = item * 2",
      "        // inside for",
      "    }",
      "    loop (idx: u64 = 0, acc: u64 = 0) {",
      "        // inside loop",
      "    }",
      "    input.map { elem =>",
      "        let mapped = elem + 1",
      "        // inside closure",
      "    }",
      "    if opt is .Some(found) && found > 0 {",
      "        // inside if-is",
      "    }",
      "    match opt {",
      "        .Some(matched) if matched > 0 => {",
      "            // inside match ok",
      "        },",
      "        .None => 0,",
      "    }",
      "    let wip = tot",
      "    ",
      "}",
      'test "local lets in parameterless test" {',
      "    let expected = 42",
      "    ",
      "}",
    ].join("\n");

    const namesAt = (marker) =>
      getLocalBindings(src, src.indexOf(marker)).map((e) => e.name);

    const forNames = namesAt("// inside for");
    for (const v of ["input", "opt", "total", "left", "right", "x", "py", "unwrapped", "item", "doubled"]) {
      assert.ok(forNames.includes(v), `Missing in for scope: ${v}`);
    }
    assert.ok(!forNames.includes("Point"));
    assert.ok(!forNames.includes("Some"));

    const loopNames = namesAt("// inside loop");
    assert.ok(loopNames.includes("idx"));
    assert.ok(loopNames.includes("acc"));
    assert.ok(!loopNames.includes("item"));
    assert.ok(!loopNames.includes("doubled"));

    const closureNames = namesAt("// inside closure");
    assert.ok(closureNames.includes("elem"));
    assert.ok(closureNames.includes("mapped"));
    assert.ok(!closureNames.includes("idx"));

    const ifIsNames = namesAt("// inside if-is");
    assert.ok(ifIsNames.includes("found"));
    assert.ok(!ifIsNames.includes("elem"));

    const matchNames = namesAt("// inside match ok");
    assert.ok(matchNames.includes("matched"));
    assert.ok(!matchNames.includes("found"));

    // In-progress `let wip = tot` must not self-suggest `wip` on its own RHS line.
    const rhsNames = getLocalBindings(
      src,
      src.indexOf("let wip = tot") + "let wip = tot".length
    ).map((e) => e.name);
    assert.ok(rhsNames.includes("total"));
    assert.ok(!rhsNames.includes("wip"));

    // After closed blocks, nested bindings must not leak, and completed `wip` is visible.
    const tailNames = namesAt("    \n}\ntest");
    assert.ok(tailNames.includes("total"));
    assert.ok(tailNames.includes("unwrapped"));
    assert.ok(tailNames.includes("wip"));
    assert.ok(!tailNames.includes("doubled"));
    assert.ok(!tailNames.includes("idx"));
    assert.ok(!tailNames.includes("elem"));
    assert.ok(!tailNames.includes("found"));
    assert.ok(!tailNames.includes("matched"));

    // Parameterless test block still completes local `let` variables.
    const testNames = getLocalBindings(src, src.lastIndexOf("    \n}")).map((e) => e.name);
    assert.ok(testNames.includes("expected"));
    assert.ok(!testNames.includes("total"));
  });

  it("detects $var and ${expr} string interpolation contexts accurately", () => {
    // Plain `$` and `$ident` inside regular double-quoted strings.
    assert.deepEqual(getLineContext('let s = "hello $'), {
      mode: "string",
      dollarStart: 15,
    });
    assert.deepEqual(getLineContext('let s = "hello $na'), {
      mode: "string",
      dollarStart: 15,
    });
    // Escaped `$$` and `\$` do not trigger variable interpolation.
    assert.deepEqual(getLineContext('let s = "cost $$'), { mode: "string" });
    assert.deepEqual(getLineContext('let s = "cost $$na'), { mode: "string" });
    assert.deepEqual(getLineContext('let s = "cost \\$na'), { mode: "string" });
    // After `.` in `"$user.name"`, `.name` is literal text in Blood.
    assert.deepEqual(getLineContext('let s = "$user.'), { mode: "string" });
    // Raw/byte/C strings and comments do not interpolate.
    assert.deepEqual(getLineContext('let s = r#"$na'), { mode: "raw_string" });
    assert.deepEqual(getLineContext('let s = b"$na'), { mode: "raw_string" });
    assert.deepEqual(getLineContext('let s = c"$na'), { mode: "raw_string" });
    assert.deepEqual(getLineContext('// "$na'), { mode: "comment" });
    // `${...}` enables full expressions, functions, and `.` lookups.
    assert.deepEqual(getLineContext('let s = "hi ${'), {
      mode: "interp",
      exprPrefix: "",
    });
    assert.deepEqual(getLineContext('let s = "hi ${std.sys.Fs.'), {
      mode: "interp",
      exprPrefix: "std.sys.Fs.",
    });
    assert.equal(extractDotPrefix('let s = "hi ${std.sys.Fs.'), "std.sys.Fs");
    assert.equal(extractDotPrefix('let s = "hi ${user.'), "user");
    assert.equal(isInCommentOrString('let s = "hi ${'), false);
    // Closing `}` returns to string mode; nested `"..."` inside `${...}` works.
    assert.deepEqual(getLineContext('let s = "hi ${foo()} $x'), {
      mode: "string",
      dollarStart: 21,
    });
    assert.deepEqual(getLineContext('let s = "outer ${"inner $x'), {
      mode: "string",
      dollarStart: 24,
    });
    assert.deepEqual(getLineContext('let s = "outer ${"inner" + fn_na'), {
      mode: "interp",
      exprPrefix: '"inner" + fn_na',
    });
    // Char literal `'"'` must not flip into string mode.
    assert.deepEqual(getLineContext("let q = '\"'; std.sys."), {
      mode: "code",
    });
    assert.equal(extractDotPrefix("let q = '\"'; std.sys."), "std.sys");
  });

  it("extracts dotted prefixes and ignores comments and strings", () => {
    assert.equal(extractDotPrefix("    std.sys.Fs."), "std.sys.Fs");
    assert.equal(extractDotPrefix("let x = mylib.Client.ne"), "mylib.Client");
    assert.equal(extractDotPrefix("    buf."), "buf");
    assert.equal(extractDotPrefix("// std.sys."), undefined);
    assert.equal(extractDotPrefix('let s = "std.sys.'), undefined);
  });

  it("parses std/pkg signatures including enum variants and struct fields", () => {
    const sample = [
      "# comment",
      "fn std.bytes.Bytes.new() -> std.bytes.Bytes",
      "fn std.bytes.Bytes.push_str(mut b: std.bytes.Bytes, s: str)",
      "fn std.sys.Fs.read_text(path: str) -> str fails { std.sys.IoError, std.Malformed }",
      "enum std.sys.IoKind { NotFound, Denied, Other { code: i32 } }",
      "enum arrow.BinaryKind { Binary LargeBinary Utf8 LargeUtf8 }",
      "struct std.sys.IoError { kind: std.sys.IoKind, path: str }",
      "impl std.Eq for std.bytes.Bytes",
      "linear struct std.crypto.Secret<T> { .. }",
    ].join("\n");

    const entries = parseSigFile(sample, "std");
    const index = new SymbolIndex();
    index.addEntries(entries);

    const stdChildren = index.lookupAfterDot("std", "", 0).entries.map((e) => e.name);
    assert.ok(stdChildren.includes("bytes"));
    assert.ok(stdChildren.includes("sys"));

    const fsMembers = index.lookupAfterDot("std.sys.Fs", "", 0).entries.map((e) => e.name);
    assert.deepEqual(fsMembers, ["read_text"]);

    const ioVariants = index.lookupAfterDot("std.sys.IoKind", "", 0).entries.map((e) => e.name);
    assert.ok(ioVariants.includes("NotFound"));
    assert.ok(ioVariants.includes("Other"));

    const arrowVariants = index.lookupAfterDot("arrow.BinaryKind", "", 0).entries.map((e) => e.name);
    assert.deepEqual(arrowVariants, ["Binary", "LargeBinary", "LargeUtf8", "Utf8"]);

    const src = "let b = std.bytes.Bytes.new()\nb.";
    const instanceMembers = index.lookupAfterDot("b", src, src.length);
    assert.equal(instanceMembers.isInstance, true);
    const names = instanceMembers.entries.map((e) => e.name);
    assert.ok(names.includes("push_str"));
    assert.ok(!names.includes("new"));

    const errSrc = "fn f(err: std.sys.IoError) {\n    err.";
    const errMembers = index.lookupAfterDot("err", errSrc, errSrc.length).entries.map((e) => e.name);
    assert.ok(errMembers.includes("kind"));
    assert.ok(errMembers.includes("path"));

    const nestedSrc = "fn f(err: std.sys.IoError) {\n    err.kind.";
    const kindMembers = index.lookupAfterDot("err.kind", nestedSrc, nestedSrc.length).entries.map((e) => e.name);
    assert.ok(kindMembers.includes("NotFound"));
  });

  it("merges workspace/third-party symbols from blood map JSON and skips priv items", () => {
    const mapJson = JSON.stringify({
      sigs: [
        {
          name: "mylib.Client",
          kind: "struct",
          visibility: "pub",
          sig: "pub struct Client",
        },
        {
          name: "mylib.Client.connect",
          kind: "fn",
          visibility: "pub",
          sig: "pub fn Client.connect(url: str) -> mylib.Client",
        },
        {
          name: "mylib.Client.send",
          kind: "fn",
          visibility: "pub",
          sig: "pub fn Client.send(mut c: Client, body: str)",
        },
        {
          name: "mylib.secret_helper",
          kind: "fn",
          visibility: "priv",
          sig: "priv fn secret_helper()",
        },
        {
          name: "mylib.Eq_for_Client",
          kind: "impl",
          visibility: "pub",
          sig: "impl std.Eq for mylib.Client",
        },
      ],
    });

    const entries = parseMapJson(mapJson);
    const index = new SymbolIndex();
    index.addEntries(entries);

    const rootNames = index.lookupAfterDot("mylib", "", 0).entries.map((e) => e.name);
    assert.deepEqual(rootNames, ["Client"]);

    const src = 'let c = mylib.Client.connect("http://localhost")\nc.';
    const instance = index.lookupAfterDot("c", src, src.length);
    assert.deepEqual(instance.entries.map((e) => e.name), ["send"]);
  });

  const bloodCmd = resolveServerCommand("blood");
  const skillDir = findSkillDir(bloodCmd);

  it("loads real toolchain std.sig and pkg.sig and indexes path deps via blood map", { skip: !skillDir }, () => {
    const index = new SymbolIndex();
    const stdEntries = parseSigFile(
      fs.readFileSync(path.join(skillDir, "std.sig"), "utf8"),
      "std"
    );
    const pkgEntries = parseSigFile(
      fs.readFileSync(path.join(skillDir, "pkg.sig"), "utf8"),
      "pkg"
    );
    index.addEntries(stdEntries);
    index.addEntries(pkgEntries);

    assert.ok(
      index.lookupAfterDot("std.sys.Fs", "", 0).entries.some((e) => e.name === "read_text")
    );
    assert.ok(
      index.lookupAfterDot("Vec", "", 0).entries.some((e) => e.name === "with_capacity")
    );
    assert.ok(
      index.lookupAfterDot("http", "", 0).entries.length > 0
    );

    const strSrc = 'let s = "hello"\ns.';
    const strMembers = index.lookupAfterDot("s", strSrc, strSrc.length).entries.map((e) => e.name);
    assert.ok(strMembers.includes("len"));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vscode-blood-map-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "app", "src"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "dep", "src"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "workspace.blood"),
        'Workspace { members: ["app", "dep"] }\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, "app", "package.blood"),
        'Package { name: "app", deps: [Dep { name: "dep", source: .Path { path: "../dep" } }] }\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, "app", "src", "main.blood"),
        "namespace app\npub fn main() -> u64 { dep.answer() }\n"
      );
      fs.writeFileSync(
        path.join(tmpDir, "dep", "package.blood"),
        'Package { name: "dep" }\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, "dep", "src", "lib.blood"),
        "namespace dep\npub fn answer() -> u64 { 42 }\n"
      );

      const json = execFileSync(bloodCmd, ["map", "--sig", "--json", "--all"], {
        cwd: path.join(tmpDir, "app"),
        encoding: "utf8",
      });
      index.addEntries(parseMapJson(json));
      const depMembers = index.lookupAfterDot("dep", "", 0).entries.map((e) => e.name);
      assert.ok(depMembers.includes("answer"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
