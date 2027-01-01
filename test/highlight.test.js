import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Gowork from "@konomanoasa/tree-sitter-gowork";
import Parser from "tree-sitter";
import { createTreeSitter } from "../scripts/tree-sitter.js";

import { checkEdits, createParser } from "./support/parser.js";

function checkColors(segments, ...editedRoots) {
  const input = segments.map(([, text]) => text).join("");
  const query = new Parser.Query(Gowork, Gowork.HIGHLIGHTS_QUERY);
  const fresh = createParser().parse(input).rootNode;
  const expected = segments.flatMap(([name, text]) =>
    Array(text.length).fill(name),
  );
  for (const root of [fresh, ...editedRoots]) {
    assert.equal(root.text, input);
    assert.equal(root.hasError, false, input);
    const actual = Array(input.length).fill("");
    for (const { node, name } of query.captures(root)) {
      assert.equal(node.childCount, 0, node.toString());
      actual.fill(name, node.startIndex, node.endIndex);
    }
    assert.deepEqual(actual, expected, input);
  }
}

test("A second slash turns a directory into a comment", () => {
  checkEdits(
    "use /",
    [
      { startIndex: 5, insert: "/x" },
      { startIndex: 5, deleteCount: 2 },
    ],
    (root, source) => {
      checkColors(
        [
          ["keyword.directive", "use"],
          ["", " "],
          source === "use /"
            ? ["string.special.path", "/"]
            : ["comment", "//x"],
        ],
        root,
      );
    },
  );
});

test("the CLI highlighter accepts the configured Tree-sitter and Neovim captures", () => {
  using runner = createTreeSitter();
  const names = JSON.parse(readFileSync(".tsqueryrc.json", "utf8"))
    .valid_captures.highlights;
  const captures = join(runner.directory, "captures.txt");
  writeFileSync(captures, Object.keys(names).join("\n"));
  const result = runner.run(
    [
      "highlight",
      "--check",
      "--captures-path",
      captures,
      "--config-path",
      runner.configPath,
      "--scope",
      "source.gowork",
      "--quiet",
    ],
    { input: "use ./m" },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stderr, /non-standard highlight capture/i);
});

test("A keyword inside a use block is a directory even after an unclosed string", () => {
  const head = 'use (\n  "a//b\\x61';
  checkEdits(
    `${head}"\n  replace\n)`,
    [
      { startIndex: head.length, deleteCount: 1 },
      { startIndex: head.length, insert: '"' },
    ],
    (root, source) => {
      checkColors(
        [
          ["keyword.directive", "use"],
          ["", " "],
          ["punctuation.bracket", "("],
          ["", "\n  "],
          ["punctuation.delimiter", '"'],
          ["string.special.path", "a//b"],
          ["string.escape", "\\x61"],
          ...(source[head.length] === '"'
            ? [["punctuation.delimiter", '"']]
            : []),
          ["", "\n  "],
          ["string.special.path", "replace"],
          ["", "\n"],
          ["punctuation.bracket", ")"],
        ],
        root,
      );
    },
  );
});

test("Paths use their declared role on each side of the replacement arrow", () => {
  checkColors([
    ["keyword.directive", "use"],
    ["", " "],
    ["string.special.path", "example.com/a"],
    ["", "\n"],
    ["keyword.directive", "replace"],
    ["", " "],
    ["module", "a"],
    ["", " "],
    ["string.special", "v1"],
    ["", " "],
    ["operator", "=>"],
    ["", " "],
    ["module", "example.com/a"],
    ["", "\n"],
    ["keyword.directive", "replace"],
    ["", " "],
    ["module", "a"],
    ["", " "],
    ["operator", "=>"],
    ["string.special.path", "../b"],
    ["comment", "//local"],
    ["", "\n"],
    ["keyword.directive", "replace"],
    ["", " "],
    ["punctuation.delimiter", '"'],
    ["module", "a"],
    ["punctuation.delimiter", '"'],
    ["operator", "=>"],
    ["", " "],
    ["punctuation.delimiter", '"'],
    ["module", "b"],
    ["punctuation.delimiter", '"'],
    ["", " "],
    ["punctuation.delimiter", '"'],
    ["string.special", "v1"],
    ["punctuation.delimiter", '"'],
  ]);
});

test("An invalid character in a setting key leaves the equals sign and value colored", () => {
  const initial = "godebug key=a=b";
  const startIndex = initial.indexOf("key") + 1;
  checkEdits(
    initial,
    [
      { startIndex, insert: "\0" },
      { startIndex, deleteCount: 1 },
    ],
    (root, source) => {
      checkColors(
        [
          ["keyword.directive", "godebug"],
          ["", " "],
          source === initial ? ["property", "key"] : ["", "k\0ey"],
          ["operator", "="],
          ["string.special", "a=b"],
        ],
        root,
      );
    },
  );
});

test("Only recognized directive names receive keyword captures", () => {
  checkColors([
    ["keyword.directive", "go"],
    ["", " "],
    ["number", "1"],
    ["punctuation.delimiter", "."],
    ["number", "27"],
    ["string.special", "rc"],
    ["number", "2"],
    ["", "\n"],
    ["keyword.directive", "toolchain"],
    ["", " "],
    ["string.special", "go1.foo"],
    ["", "\n"],
    ["keyword.directive", "godebug"],
    ["", " "],
    ["property", "use"],
    ["operator", "="],
    ["string.special", "go=replace"],
    ["", "\n"],
    ["", "module m\nrequire\n"],
    ["keyword.directive", "use"],
    ["", " "],
    ["string.special.path", "module"],
    ["", " extra\n"],
    ["keyword.directive", "go"],
    ["", " "],
    ["punctuation.delimiter", '"'],
    ["string", "1.27.0"],
    ["punctuation.delimiter", '"'],
  ]);
});

test("A slash after a completed directive gains comment color when the second slash arrives", () => {
  const initial = "use / /";
  checkEdits(
    initial,
    [{ startIndex: initial.length, insert: "/" }],
    (root, source) => {
      checkColors(
        [
          ["keyword.directive", "use"],
          ["", " "],
          ["string.special.path", "/"],
          ["", " "],
          source === initial ? ["", "/"] : ["comment", "//"],
        ],
        root,
      );
    },
  );
});

test("The same arrow spelling can be a path and an operator", () => {
  checkColors([
    ["keyword.directive", "replace"],
    ["", " "],
    ["module", "=>"],
    ["", " "],
    ["operator", "=>"],
    ["", " "],
    ["string.special.path", "./local"],
  ]);
});
