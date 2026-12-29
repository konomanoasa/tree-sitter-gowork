import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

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
