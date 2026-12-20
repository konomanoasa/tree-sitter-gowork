import assert from "node:assert/strict";
import { after } from "node:test";
import Gowork from "@konomanoasa/tree-sitter-gowork";
import Parser from "tree-sitter";
import { createTreeSitter } from "../../scripts/tree-sitter.js";

const runner = createTreeSitter();
after(() => runner.close());

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(Gowork);
  return parser;
}

export function parseUtf8(input, ...edits) {
  const result = runner.run(
    [
      "parse",
      "--grammar-path",
      ".",
      "--encoding",
      "utf8",
      "--cst",
      ...edits.flatMap((edit) => ["--edits", edit]),
    ],
    { input },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

function snapshot(node) {
  return [
    node.type,
    node.isNamed,
    node.isMissing,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
    node.children.map((child, index) => [
      node.fieldNameForChild(index),
      snapshot(child),
    ]),
  ];
}

export function checkEdits(initial, edits, verify = (_root, _source) => {}) {
  const parser = createParser();
  let source = initial;
  let tree = parser.parse(source);
  verify(tree.rootNode, source);
  for (const [
    index,
    { startIndex, deleteCount = 0, insert = "" },
  ] of edits.entries()) {
    const oldEndIndex = startIndex + deleteCount;
    const newEndIndex = startIndex + insert.length;
    assert.ok(startIndex >= 0 && oldEndIndex <= source.length);
    const next =
      source.slice(0, startIndex) + insert + source.slice(oldEndIndex);
    tree.edit({
      startIndex,
      oldEndIndex,
      newEndIndex,
      startPosition: point(source, startIndex),
      oldEndPosition: point(source, oldEndIndex),
      newEndPosition: point(next, newEndIndex),
    });
    tree = parser.parse(next, tree);
    const fresh = parser.parse(next);
    assert.deepEqual(
      snapshot(tree.rootNode),
      snapshot(fresh.rootNode),
      JSON.stringify({ index, edit: edits[index], next }),
    );
    verify(tree.rootNode, next);
    source = next;
  }
}
