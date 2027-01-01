import assert from "node:assert/strict";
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

test("A surrogate pair split across buffers keeps one word, setting or text leaf", () => {
  const parser = createParser();
  for (const [source, type, text] of [
    ["use aaaaaa\u{105b9}b", "identifier_text", "aaaaaa\u{105b9}b"],
    ["use \u{105bb}/x// note", "identifier_text", "\u{105bb}/x"],
    ["toolchain go1.a😀b", "toolchain_name", "go1.a😀b"],
    ["godebug a😀b=x", "godebug_key", "a😀b"],
    ["godebug a=aaa😀b", "godebug_value", "aaa😀b"],
    ['use "a😀b"', "string_text", "a😀b"],
    ["//aaaa😀b", "comment_text", "aaaa😀b"],
  ]) {
    const bufferSize = source.search(/[\ud800-\udbff]/) + 2;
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
    ["use a\udc00\udc00\ud800😀b", "identifier_text"],
    ['use "a\udc00\udc00\ud800😀b"', "string_text"],
    ["//a\udc00\udc00\ud800😀b", "comment_text"],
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
      [["invalid_encoding", "\udc00\udc00\ud800"]],
      source,
    );
    assert.deepEqual(
      root.descendantsOfType(type).map((node) => node.text),
      ["a", "😀b"],
      source,
    );
  }
  const source = "use !~\ud800\ue000\u0001\u007f\u{f0000}😀b";
  const root = parser.parse(source, null, { bufferSize: 12 }).rootNode;
  assert.deepEqual(
    root.descendantsOfType("invalid_encoding").map((node) => node.text),
    ["\ud800"],
  );
  assert.deepEqual(
    root.descendantsOfType("invalid_character").map((node) => node.text),
    ["\ue000\u0001\u007f\u{f0000}"],
  );
  assert.deepEqual(
    root.descendantsOfType("identifier_text").map((node) => node.text),
    ["!~", "😀b"],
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
