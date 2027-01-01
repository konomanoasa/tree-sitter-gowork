import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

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
    ["\\x:", "invalid_syntax", "\\x"],
    ["\\x@", "invalid_syntax", "\\x"],
    ["\\x`", "invalid_syntax", "\\x"],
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

test("Each punctuation mark is a word of its own without blanks around it", () => {
  const parser = createParser();
  for (const mark of ["(", ")", "[", "]", "{", "}", ","]) {
    const source = `use a${mark}b`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("identifier").map((node) => node.text),
      ["a", mark, "b"],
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
    ["\u0175s", "unknown_directive", "invalid_syntax"],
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
    "go go1.27/",
    "toolchain go/",
    "toolchain default/",
    "toolchain \0/",
    "toolchain go1\ud800/",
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
    ["replace a /", "/"],
    ["replace a =/", "=/"],
    ["replace a => b/", "b/"],
    ["toolchain go1.27/", "go1.27/"],
    ["toolchain go1.\ud800/", "/"],
    ["godebug a/", "a/"],
    ["godebug a=b/", "b/"],
    ['godebug a="/', '"/'],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.descendantsOfType("comment_prefix").length, 0, source);
    const last = root.namedDescendantForIndex(source.length - 1);
    assert.equal(last.text, word, source);
  }
});
