import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gowork";
import Parser from "tree-sitter";

test("Node.js parses a workspace and exposes its query and metadata", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = "use ./m";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "go_work");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.equal(root.descendantsOfType("syntax_issue").length, 0);
  const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  assert.deepEqual(
    query.captures(root).map(({ name, node }) => [name, node.text]),
    [
      ["keyword.directive", "use"],
      ["string.special.path", "./m"],
    ],
  );
  assert.ok(
    language.nodeTypeInfo.some(
      ({ type, named }) => named && type === "use_directive",
    ),
  );
});
