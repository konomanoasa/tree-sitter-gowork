import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createParser, parseUtf8 } from "./support/parser.js";

test("UTF-8 and UTF-16 trees agree on fields, hierarchy and byte ranges including the BOM", () => {
  const source =
    '\uFEFFgo 1.27\r\nuse (\n "日本/😀" // 未完\n)\nreplace a => ../日\ngodebug x=😀\n';
  const rows = source.split("\n");
  function bytes({ row, column }) {
    return `${row}:${Buffer.byteLength(rows[row].slice(0, column))}`;
  }
  const utf16 = [];
  function visit(node, field, depth) {
    utf16.push([
      bytes(node.startPosition),
      bytes(node.endPosition),
      depth,
      field,
      node.isNamed ? node.type : JSON.stringify(node.type),
    ]);
    node.children.forEach((child, i) => {
      visit(child, node.fieldNameForChild(i) ?? "", depth + 1);
    });
  }
  visit(createParser().parse(source).rootNode, "", 0);
  const utf8 = [];
  let base;
  for (const line of parseUtf8(Buffer.from(source)).split("\n")) {
    if (!line.trim()) continue;
    const match = /^(\d+:\d+)\s+- (\d+:\d+)\s+((?:(\w+): )?(\w+|".*"))/.exec(
      line,
    );
    assert.ok(match, line);
    const [, start, end, entry, field = "", type] = match;
    const indent = line.indexOf(entry);
    base ??= indent;
    utf8.push([start, end, (indent - base) / 2, field, type]);
  }
  assert.deepEqual(utf8, utf16);
});

test("A quoted directory keeps delimiters, escape introducers and digits", () => {
  const source = String.raw`use "m\\\x6d\155\u006d\U0000006d"`;
  const tree = createParser().parse(source);
  assert.equal(tree.rootNode.hasError, false);
  const parts = [];
  function visit(node) {
    if (node.childCount === 0) parts.push(node.text);
    for (const child of node.children) visit(child);
  }
  visit(tree.rootNode);
  assert.deepEqual(parts, [
    "use",
    '"',
    "m",
    "\\\\",
    "\\x",
    "6d",
    "\\",
    "155",
    "\\u",
    "006d",
    "\\U",
    "0000006d",
    '"',
  ]);
});

test("Every directive follows the declared fields, cardinality and child types in node-types.json", () => {
  const metadata = JSON.parse(
    readFileSync(new URL("../src/node-types.json", import.meta.url), "utf8"),
  );
  function checkNode(node) {
    const info = metadata.find(
      ({ type, named }) => type === node.type && named === node.isNamed,
    );
    assert.ok(info, node.type);
    if (!node.isNamed) return;
    const slots = new Map(Object.entries(info.fields ?? {}));
    if (info.children) slots.set("", info.children);
    const counts = new Map();
    node.children.forEach((child, i) => {
      checkNode(child);
      const field = node.fieldNameForChild(i) ?? "";
      if (!field && !child.isNamed) return;
      const spec = slots.get(field);
      const label = `${node.type}.${field} -> ${child.type}`;
      assert.ok(spec, label);
      assert.ok(
        spec.types.some(
          ({ type, named }) => type === child.type && named === child.isNamed,
        ),
        label,
      );
      counts.set(field, (counts.get(field) ?? 0) + 1);
    });
    for (const [field, spec] of slots) {
      const count = counts.get(field) ?? 0;
      const label = `${node.type}.${field}`;
      if (spec.required) assert.ok(count > 0, label);
      if (!spec.multiple) assert.ok(count <= 1, label);
    }
  }
  const parser = createParser();
  for (const [name, args, block] of [
    ["use", "./m", true],
    ["go", "1.27.0rc1", false],
    ["toolchain", "default", false],
    ["godebug", "x=y", true],
    ["replace", "a => b v1", true],
  ]) {
    for (const [body, accepted] of [
      [args, true],
      [`(\n${args}\n${args}\n)`, block],
      ["()", block],
      ["", false],
      [`${args} extra`, false],
    ]) {
      for (const suffix of ["", "//note\n"]) {
        const source = `${name} ${body}${suffix}`;
        const root = parser.parse(source).rootNode;
        assert.equal(root.hasError, false, source);
        assert.equal(root.firstNamedChild?.type, `${name}_directive`, source);
        assert.equal(
          root.descendantsOfType("syntax_issue").length === 0,
          accepted,
          source,
        );
        if (suffix) assert.equal(root.lastNamedChild?.type, "comment", source);
        checkNode(root);
      }
    }
  }
});

test("A field lookup returns a direct child, never one nested in a spec or comment", () => {
  const metadata = JSON.parse(
    readFileSync(new URL("../src/node-types.json", import.meta.url), "utf8"),
  );
  const fields = new Set(
    metadata.flatMap(({ fields = {} }) => Object.keys(fields)),
  );
  const parser = createParser();
  function checkNode(node, source) {
    for (const field of fields) {
      const index = node.children.findIndex(
        (_, i) => node.fieldNameForChild(i) === field,
      );
      assert.equal(
        node.childForFieldName(field)?.id,
        node.children[index]?.id,
        `${node.type}.${field} in ${JSON.stringify(source)}`,
      );
    }
    for (const child of node.children) checkNode(child, source);
  }
  for (const source of [
    "// \ud800",
    "use m // \ud800\nx",
    "use ( // \ud800\n a b\n",
    "use (\n a // \ud800\n",
    "replace (\n a =\n b v1 => c v2 x\n)",
  ])
    checkNode(parser.parse(source).rootNode, source);
});

test("A surrogate pair split across buffers keeps one word, setting or text leaf", () => {
  const parser = createParser();
  for (const [source, type, text] of [
    ["use aaaaaa😀b", "identifier_text", "aaaaaa😀b"],
    ["use 😀/x// note", "identifier_text", "😀/x"],
    ["toolchain go1.a😀b", "toolchain_name", "go1.a😀b"],
    ["godebug a😀b=x", "godebug_key", "a😀b"],
    ["godebug a=aaa😀b", "godebug_value", "aaa😀b"],
    ['use "a😀b"', "string_text", "a😀b"],
    ["//aaaa😀b", "comment_text", "aaaa😀b"],
  ]) {
    const bufferSize = source.indexOf("😀") + 2;
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
    assert.deepEqual(
      root.descendantsOfType(type).map((node) => node.text),
      [text],
      source,
    );
  }
});

test("Decoding errors stop before a valid pair and remain distinct from nonprinting characters", () => {
  const parser = createParser();
  for (const [source, type] of [
    ["use a\udc00\ud800😀b", "identifier_text"],
    ['use "a\udc00\ud800😀b"', "string_text"],
    ["//a\udc00\ud800😀b", "comment_text"],
  ]) {
    const bufferSize = source.indexOf("😀") + 2;
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((node) => [
          node.firstNamedChild?.firstNamedChild?.type,
          node.text,
        ]),
      [["invalid_encoding", "\udc00\ud800"]],
      source,
    );
    assert.deepEqual(
      root.descendantsOfType(type).map((node) => node.text),
      ["a", "😀b"],
      source,
    );
  }
  const source = "use a\u0001\u007f\u{f0000}😀b";
  const root = parser.parse(source, null, { bufferSize: 9 }).rootNode;
  assert.deepEqual(
    root.descendantsOfType("invalid_character").map((node) => node.text),
    ["\u0001\u007f\u{f0000}"],
  );
  assert.deepEqual(
    root.descendantsOfType("identifier_text").map((node) => node.text),
    ["a", "😀b"],
  );
});

test("An escape stops before a decoding error but consumes an entire split character", () => {
  for (const [input, kind, expected, damage] of [
    ["\\😀", "invalid_escape", "\\😀", ""],
    ["\\u0😀", "invalid_escape", "\\u0", ""],
    ["\\\ud800", "escape_prefix", "\\", "\ud800"],
    ["\\u0\ud800", "escape_prefix", "\\u0", "\ud800"],
    ["\\3\ud800", "escape_prefix", "\\3", "\ud800"],
    ["\\4\ud800", "invalid_escape", "\\4", "\ud800"],
    ["\\ud8\ud800", "invalid_escape", "\\ud8", "\ud800"],
  ]) {
    const source = `use "a${input}b"`;
    const bufferSize = source.search(/[\ud800-\udbff]/) + 2;
    const root = createParser().parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType(kind).map((node) => node.text),
      [expected],
      source,
    );
    assert.deepEqual(
      root
        .descendantsOfType("invalid_encoding")
        .map((node) => node.text)
        .join(),
      damage,
      source,
    );
  }
});

test("Each undecodable span has one encoding issue and leaves the next line intact", () => {
  const source = Buffer.from(
    '//@@日\nuse a@b\nuse "\\@x"\nuse "\\u0@"\ngo @\ntoolchain go@x\ngodebug key=@\nuse m',
  );
  for (let i = 0; i < source.length; i++) if (source[i] === 64) source[i] = 255;
  const output = parseUtf8(source);
  const reasons = Array.from(
    output.matchAll(
      /^(\d+:\d+)\s+- (\d+:\d+)\s+(invalid_\w+|missing_\w+|unexpected_argument)\b/gm,
    ),
  )
    .filter(([, , , reason]) => reason !== "invalid_syntax")
    .map(([, start, end, reason]) => [start, end, reason]);
  assert.deepEqual(reasons, [
    ["0:2", "0:4", "invalid_encoding"],
    ["1:5", "1:6", "invalid_encoding"],
    ["2:6", "2:7", "invalid_encoding"],
    ["3:8", "3:9", "invalid_encoding"],
    ["4:3", "4:4", "invalid_encoding"],
    ["5:12", "5:13", "invalid_encoding"],
    ["6:12", "6:13", "invalid_encoding"],
  ]);
  assert.match(output, /7:0\s+- 7:5\s+use_directive/);
});

test("Only the initial BOM is skipped and controls remain text in comments and strings", () => {
  const source = '\uFEFFuse a\0\uFEFFb\nuse "\uFEFF\0"//\0\uFEFF';
  const root = createParser().parse(source).rootNode;
  assert.equal(root.startIndex, 1);
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType("invalid_character")
      .map((n) => [n.text, n.startIndex, n.endIndex]),
    [["\0\uFEFF", 6, 8]],
  );
  assert.equal(root.descendantsOfType("string_text")[0].text, "\uFEFF\0");
  assert.equal(root.descendantsOfType("comment_text")[0].text, "\0\uFEFF");
});

test("A nonprinting run is reported once within the word that contains it", () => {
  const parser = createParser();
  for (const [line, owner] of [
    ["u\0\uFEFFse m", "go_work"],
    ["go \0\uFEFF1.27", "go_directive"],
    ["go 1.27\0\uFEFF", "go_version"],
    ["toolchain go1.\0\uFEFF5", "toolchain_directive"],
    ["godebug k\0\uFEFFey=value", "godebug_spec"],
    ["godebug key=x\0\uFEFFy", "godebug_spec"],
  ]) {
    const root = parser.parse(`${line}\nuse next`).rootNode;
    assert.equal(root.hasError, false, line);
    const start = line.indexOf("\0");
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((n) => [
          n.parent?.type,
          n.firstNamedChild?.type,
          n.firstNamedChild?.firstNamedChild?.type,
          n.startIndex,
          n.endIndex,
        ]),
      [[owner, "invalid_syntax", "invalid_character", start, start + 2]],
      line,
    );
    assert.equal(root.lastNamedChild?.text, "use next", line);
    if (line.endsWith("=value"))
      assert.equal(root.descendantsOfType("godebug_value")[0].text, "value");
  }
});

test("A decoding failure in a debug key leaves the assignment and its value intact", () => {
  const bytes = Buffer.concat([
    Buffer.from("godebug k"),
    Buffer.from([255]),
    Buffer.from("y=a=b"),
  ]);
  const output = parseUtf8(bytes);
  assert.match(output, /0:9\s+- 0:10\s+invalid_encoding/);
  assert.match(output, /0:11\s+- 0:12\s+"="/);
  assert.match(output, /0:12\s+- 0:15\s+value: godebug_value/);
  assert.doesNotMatch(output, /unexpected_argument|missing_equals/);
});

test("Numeric escapes distinguish a completable prefix from an impossible digit or value", () => {
  const parser = createParser();
  for (const [spelling, outcome, read = spelling] of [
    ["\\000", null],
    ["\\377", null],
    ["\\x09", null],
    ["\\xaf", null],
    ["\\xAF", null],
    ["\\uD7ff", null],
    ["\\uE000", null],
    ["\\U0010ffff", null],
    ["\\", "incomplete_syntax"],
    ["\\37", "incomplete_syntax"],
    ["\\uD7", "incomplete_syntax"],
    ["\\U0010", "incomplete_syntax"],
    ["\\18", "invalid_syntax", "\\1"],
    ["\\xg", "invalid_syntax", "\\x"],
    ["\\40", "invalid_syntax"],
    ["\\400", "invalid_syntax"],
    ["\\777", "invalid_syntax"],
    ["\\uD8", "invalid_syntax"],
    ["\\uD800", "invalid_syntax"],
    ["\\uDFFF", "invalid_syntax"],
    ["\\U0011", "invalid_syntax"],
    ["\\U00110000", "invalid_syntax"],
  ]) {
    for (const end of ["", "\n"]) {
      const input = `use "${spelling}${end}`;
      const root = parser.parse(input).rootNode;
      assert.equal(root.hasError, false, input);
      assert.deepEqual(
        root
          .descendantsOfType("invalid_escape")
          .map((node) => [node.parent?.type, node.text]),
        outcome ? [[end ? "invalid_syntax" : outcome, read]] : [],
        input,
      );
      assert.deepEqual(
        root.descendantsOfType("numeric_escape").map((node) => node.text),
        outcome ? [] : [spelling],
        input,
      );
      assert.equal(root.descendantsOfType("missing_quote").length, 1, input);
    }
  }
});

test("Simple escapes before a colon do not denote drive letters", () => {
  const parser = createParser();
  for (const spelling of ["a", "b", "f", "n", "r", "t", "v"]) {
    const path = `"\\${spelling}:dir"`;
    const source = `replace a => ${path} v1.2.3`;
    const root = parser.parse(source).rootNode;
    const spec = root.firstNamedChild?.childForFieldName("spec");
    assert.equal(root.hasError, false, source);
    assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
    assert.equal(
      spec?.childForFieldName("new_path")?.type,
      "module_path",
      source,
    );
    assert.equal(
      spec?.childForFieldName("new_version")?.text,
      "v1.2.3",
      source,
    );
  }
});

test("A drive path remains a file while the missing source can still be supplied", () => {
  const parser = createParser();
  for (const path of ["v:src", '"v:src"', '"\\x76:src"']) {
    const source = `replace => ${path}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false);
    const spec = root.firstNamedChild?.childForFieldName("spec");
    assert.equal(
      spec?.childForFieldName("new_path")?.type,
      "file_path",
      source,
    );
    const outcome = spec?.childForFieldName("issue")?.firstNamedChild;
    assert.equal(outcome?.type, "incomplete_syntax", source);
    assert.equal(outcome?.firstNamedChild?.type, "missing_module_path", source);
  }
});

test("A word with an undecodable character keeps its readable pieces and quotes apart", () => {
  const parser = createParser();
  function leaves(node) {
    if (node.childCount > 0) return node.children.flatMap(leaves);
    return node.isNamed ? [`${node.type} ${node.text}`] : [];
  }
  for (const [source, ...expected] of [
    [
      "u'\ud800se m",
      "identifier_text u",
      "invalid_quote '",
      "invalid_encoding \ud800",
      "identifier_text se",
      "identifier_text m",
    ],
    [
      "go '1\ud800",
      "invalid_quote '",
      "identifier_text 1",
      "invalid_encoding \ud800",
    ],
    [
      "go 1'\ud800",
      "decimal_digits 1",
      "invalid_quote '",
      "invalid_encoding \ud800",
    ],
    [
      "toolchain go1.\ud800'x'",
      "identifier_text go1.",
      "invalid_encoding \ud800",
      "identifier_text 'x'",
    ],
    [
      "godebug a'\ud800=b",
      "identifier_text a",
      "invalid_quote '",
      "invalid_encoding \ud800",
      "godebug_value b",
    ],
    [
      "godebug a\ud800",
      "identifier_text a",
      "invalid_encoding \ud800",
      "missing_equals ",
    ],
    [
      "replace a v =\ud800",
      "identifier_text a",
      "identifier_text v",
      "identifier_text =",
      "invalid_encoding \ud800",
      "missing_arrow ",
    ],
  ])
    assert.deepEqual(leaves(parser.parse(source).rootNode), expected, source);
});

test("Only a drive letter, a separator or a complete dot name denotes a directory", () => {
  const parser = createParser();
  for (const [path, kind] of [
    ["a:b", "file_path"],
    ["z:b", "file_path"],
    ["A:b", "file_path"],
    ["Z:b", "file_path"],
    ["@:b", "module_path"],
    ['"\\\\b"', "file_path"],
    ['".\\\\b"', "file_path"],
    [".\ud800", "module_path"],
    ["..\ud800", "module_path"],
    ['".\ud800"', "module_path"],
    ["./\ud800", "file_path"],
  ]) {
    const source = `replace a => ${path}\nuse m`;
    const spec = parser
      .parse(source)
      .rootNode.firstNamedChild?.childForFieldName("spec");
    assert.equal(spec?.childForFieldName("new_path")?.type, kind, source);
    assert.equal(
      spec?.descendantsOfType("missing_version").length,
      kind === "module_path" ? 1 : 0,
      source,
    );
  }
});

test("A word grows into a name only from its prefix at the end of the file", () => {
  const parser = createParser();
  for (const [source, reason, outcome] of [
    ["us", "unknown_directive", "incomplete_syntax"],
    ["us\n", "unknown_directive", "invalid_syntax"],
    ["usx", "unknown_directive", "invalid_syntax"],
    ["toolchain go", "invalid_toolchain_name", "incomplete_syntax"],
    ["toolchain go\n", "invalid_toolchain_name", "invalid_syntax"],
    ["toolchain gox", "invalid_toolchain_name", "invalid_syntax"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType(reason).map((node) => node.parent?.type),
      [outcome],
      source,
    );
  }
});

test("A slash at the end of the file joins an argument but no other word", () => {
  const parser = createParser();
  for (const source of [
    "use/",
    "us/",
    "x y/",
    "use m x/",
    "go /",
    "go 1.27/",
    "go 1.27rc/",
    "go x/",
    "toolchain go/",
    "toolchain default/",
    "replace a v =/",
    "replace a v x/",
  ]) {
    const last = parser.parse(source).rootNode.lastNamedChild;
    assert.equal(last?.startIndex, source.length - 1, source);
    assert.equal(last?.firstNamedChild?.type, "incomplete_syntax", source);
    assert.equal(
      last?.firstNamedChild?.firstNamedChild?.type,
      "comment_prefix",
      source,
    );
  }
  for (const [source, word] of [
    ["use m/", "m/"],
    ["replace a =/", "=/"],
    ["replace a => b/", "b/"],
    ["toolchain go1.27/", "go1.27/"],
    ["godebug a/", "a/"],
    ["godebug a=b/", "b/"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.descendantsOfType("comment_prefix").length, 0, source);
    const last = root.namedDescendantForIndex(source.length - 1);
    assert.equal(last.text, word, source);
  }
});
