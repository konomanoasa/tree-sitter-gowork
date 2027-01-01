import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEdits, parseUtf8 } from "./support/parser.js";

function issues(root) {
  return root
    .descendantsOfType("syntax_issue")
    .map((node) => [
      node.parent.type,
      node.firstNamedChild.type,
      node.firstNamedChild.firstNamedChild.type,
      node.startIndex,
      node.endIndex,
    ]);
}

test("Terminating a missing path changes the outcome until the path is inserted", () => {
  checkEdits(
    "use",
    [
      { startIndex: 3, insert: "\n" },
      { startIndex: 3, insert: " ./m" },
    ],
    (root, source) => {
      assert.equal(root.hasError, false);
      const directive = root.firstNamedChild;
      assert.equal(directive.type, "use_directive");
      const issue = directive.childForFieldName("issue");
      if (source === "use ./m\n") {
        assert.equal(issue, null);
        assert.equal(
          directive.childForFieldName("spec").childForFieldName("path").text,
          "./m",
        );
        return;
      }
      assert.equal(issue.type, "syntax_issue");
      assert.deepEqual([issue.startIndex, issue.endIndex], [3, 3]);
      const outcome = issue.firstNamedChild;
      assert.equal(
        outcome.type,
        source === "use" ? "incomplete_syntax" : "invalid_syntax",
      );
      assert.equal(outcome.firstNamedChild.type, "missing_file_path");
    },
  );
});

test("Inserting and removing the block close preserves paths and comment owners", () => {
  const open = 'use ( // open\n  replace\n  "./m" // path\n';
  checkEdits(
    `${open}) // closed`,
    [
      { startIndex: open.length, deleteCount: 1 },
      { startIndex: open.length, insert: ")" },
    ],
    (root, source) => {
      const closed = source[open.length] === ")";
      const directive = root.firstNamedChild;
      assert.equal(root.hasError, false);
      assert.deepEqual(
        directive.childrenForFieldName("spec").map((node) => node.text),
        ["replace", '"./m"'],
      );
      assert.deepEqual(
        root
          .descendantsOfType("comment")
          .map((node) => [node.text, node.parent.type]),
        [
          ["// open", "use_directive"],
          ["// path", "use_directive"],
          ["// closed", closed ? "go_work" : "use_directive"],
        ],
      );
      assert.deepEqual(
        issues(root),
        closed
          ? []
          : [
              [
                "use_directive",
                "incomplete_syntax",
                "missing_block_close",
                source.length,
                source.length,
              ],
            ],
      );
    },
  );
});

test("Removing and restoring the space after an arrow keeps the target and the comment", () => {
  for (const target of ['"../a b"', "/a", "m v1"]) {
    const initial = `replace a => ${target}//note`;
    const startIndex = initial.indexOf(">") + 1;
    checkEdits(
      initial,
      [
        { startIndex, deleteCount: 1 },
        { startIndex, insert: " " },
      ],
      (root, source) => {
        const spec = root.firstNamedChild.childForFieldName("spec");
        assert.equal(
          spec.childForFieldName("new_path").text,
          target === "m v1" ? "m" : target,
        );
        assert.equal(root.lastNamedChild.text, "//note");
        const issues = root.descendantsOfType("syntax_issue");
        assert.deepEqual(
          issues.map((n) => [
            n.firstNamedChild.firstNamedChild.type,
            n.startIndex,
            n.endIndex,
          ]),
          source === initial ? [] : [["missing_space", startIndex, startIndex]],
        );
      },
    );
  }
});

test("Deleting the target preserves the arrow and the next use directive", () => {
  const initial = "replace a => ../b\nuse ./m";
  const startIndex = initial.indexOf("../b");
  checkEdits(
    initial,
    [
      { startIndex, deleteCount: 4 },
      { startIndex, insert: "../b" },
    ],
    (root, source) => {
      assert.equal(root.hasError, false);
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.equal(spec.childForFieldName("old_path").text, "a");
      assert.equal(spec.children[1].type, "=>");
      assert.equal(
        spec.childForFieldName("new_path")?.text,
        source === initial ? "../b" : undefined,
      );
      assert.deepEqual(
        issues(root),
        source === initial
          ? []
          : [
              [
                "replace_spec",
                "invalid_syntax",
                "missing_replacement",
                startIndex,
                startIndex,
              ],
            ],
      );
      assert.equal(root.lastNamedChild.type, "use_directive");
      assert.equal(root.lastNamedChild.text, "use ./m");
    },
  );
});

test("Go and toolchain edits preserve settings and the following use directive", () => {
  const initial =
    "go 1.27.0\ntoolchain go1.27.5\ngodebug default=go1.27\nuse ./m";
  const equals = initial.indexOf("=");
  checkEdits(
    initial,
    [
      { startIndex: 3, deleteCount: 6, insert: "1.26rc" },
      { startIndex: 9, insert: "2" },
      { startIndex: 9, deleteCount: 1 },
      { startIndex: 3, deleteCount: 6, insert: "1.27.0" },
      { startIndex: initial.indexOf("go1"), deleteCount: 8, insert: "default" },
      { startIndex: equals - 1, deleteCount: 1 },
      { startIndex: equals - 1, insert: "=" },
    ],
    (root, source) => {
      assert.equal(root.hasError, false, source);
      assert.equal(root.lastNamedChild.type, "use_directive");
      assert.equal(root.lastNamedChild.text, "use ./m");
      assert.equal(
        root.descendantsOfType("missing_equals").length,
        source.includes("=") ? 0 : 1,
      );
      assert.equal(
        root.descendantsOfType("missing_release_number").length,
        source.includes("rc\n") ? 1 : 0,
      );
    },
  );
});

test("Removing and restoring a low surrogate updates the preceding word or escape", () => {
  for (const { initial, complete, broken } of [
    {
      initial: "use a😀b\n",
      complete: [["identifier_text", "a😀b"]],
      broken: [
        ["identifier_text", "a"],
        ["invalid_encoding", "\ud83d"],
        ["identifier_text", "b"],
      ],
    },
    {
      initial: 'use "\\u0😀"',
      complete: [
        ["invalid_escape", "\\u0"],
        ["string_text", "😀"],
      ],
      broken: [
        ["escape_prefix", "\\u0"],
        ["invalid_encoding", "\ud83d"],
      ],
    },
  ]) {
    const startIndex = initial.indexOf("😀") + 1;
    checkEdits(
      initial,
      [
        { startIndex, deleteCount: 1 },
        { startIndex, insert: initial[startIndex] },
      ],
      (root, source) => {
        assert.equal(root.hasError, false, source);
        const parts = root.descendantsOfType([
          "identifier_text",
          "invalid_encoding",
          "invalid_escape",
          "escape_prefix",
          "string_text",
        ]);
        assert.deepEqual(
          parts.map((node) => [node.type, node.text]),
          source === initial ? complete : broken,
          source,
        );
      },
    );
  }
});

test("A replacement switches between local and versioned module paths", () => {
  const initial = "replace a => ./dir";
  const startIndex = initial.indexOf("./");
  checkEdits(
    initial,
    [
      { startIndex, deleteCount: 2 },
      { startIndex: startIndex + 3, insert: " v1" },
      { startIndex: initial.indexOf("=>"), deleteCount: 2 },
      { startIndex: initial.indexOf("=>"), insert: "=>" },
      { startIndex, deleteCount: 6, insert: "./dir" },
    ],
    (root, source) => {
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.equal(root.hasError, false, source);
      if (!source.includes("=>"))
        assert.equal(spec.descendantsOfType("missing_arrow").length, 1);
      else
        assert.equal(
          spec.childForFieldName("new_path").type,
          source === initial ? "file_path" : "module_path",
        );
    },
  );
});

test("Reversing edits to an arrow, quote, line break and block close restores the same workspace", () => {
  const initial = 'replace m => ../m\nuse (\n  "日本/😀"\n  ./x\n)\n';
  const broken = 'replace m  ../m\nuse (\n  "日本/😀  ./x\n\n';
  const quote = initial.indexOf('"\n');
  const positions = [
    [initial.indexOf("=>"), 2],
    [quote, 1],
    [quote + 1, 1],
    [initial.indexOf(")"), 1],
  ];
  for (const sequence of [positions, positions.toReversed()]) {
    const remove = [];
    const restore = [];
    let shift = 0;
    for (const [position, deleteCount] of sequence) {
      const startIndex = position - shift;
      remove.push({ startIndex, deleteCount });
      restore.unshift({
        startIndex,
        insert: initial.slice(position, position + deleteCount),
      });
      if (sequence === positions) shift += deleteCount;
    }
    let step = 0;
    checkEdits(initial, remove.concat(restore), (root, source) => {
      assert.equal(root.hasError, false, source);
      if (step === 0 || step === 2 * positions.length) {
        assert.equal(source, initial);
        assert.deepEqual(issues(root), []);
      }
      if (step === positions.length) {
        assert.equal(source, broken);
        const arrow = broken.indexOf("\n");
        const end = broken.indexOf("\n\n");
        assert.deepEqual(issues(root), [
          ["replace_spec", "invalid_syntax", "missing_arrow", arrow, arrow],
          ["interpreted_string", "invalid_syntax", "missing_quote", end, end],
          [
            "use_directive",
            "incomplete_syntax",
            "missing_block_close",
            broken.length,
            broken.length,
          ],
        ]);
        assert.equal(
          root.descendantsOfType("string_text")[0].text,
          "日本/😀  ./x",
        );
      }
      step++;
    });
  }
});

test("Seeded edits and their inverse preserve every field, range and issue across directives", () => {
  const seed = 0x776f726b;
  const steps = 48;
  const initial =
    'use "m\\x61"\r\ngo 1.27.0\ntoolchain go1.27.5\ngodebug a=b\nuse (\n ./a // local\n "./b"\n)\nreplace a => ../a\n';
  const fragments = [
    "\n",
    "\r\n",
    '"',
    "//",
    "(",
    ")",
    " ",
    "\\",
    "v1",
    "=>",
    "日",
    "",
    "=",
  ];
  let state = seed;
  function pick(size) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state * size) / 2 ** 32);
  }
  let source = initial;
  const edits = [];
  const inverse = [];
  for (let i = 0; i < steps; i++) {
    const startIndex = pick(source.length);
    const insert = fragments[pick(fragments.length)];
    const deleteCount = Math.min(
      insert ? pick(3) : 1,
      source.length - startIndex,
    );
    const end = startIndex + deleteCount;
    edits.push({ startIndex, deleteCount, insert });
    inverse.push({
      startIndex,
      deleteCount: insert.length,
      insert: source.slice(startIndex, end),
    });
    source = source.slice(0, startIndex) + insert + source.slice(end);
  }
  let restored;
  checkEdits(initial, edits.concat(inverse.reverse()), (root, input) => {
    assert.equal(root.hasError, false, JSON.stringify({ seed, input }));
    restored = input;
  });
  assert.equal(restored, initial);
});

test("Repairing a malformed byte after a multibyte path agrees with a fresh UTF-8 parse", () => {
  const before = Buffer.from("use 日本");
  const after = Buffer.from("m\nreplace a => ../a\n");
  const initial = Buffer.concat([before, Buffer.from([255]), after]);
  const fixed = Buffer.concat([before, Buffer.from("/"), after]);
  const repaired = parseUtf8(initial, `0,${before.length} 1 /`);
  assert.doesNotMatch(repaired, /syntax_issue/);
  assert.equal(repaired, parseUtf8(fixed));
});

test("Finishing a line comment preserves the completed argument before the first slash", () => {
  for (const before of [
    "",
    "use m ",
    "go 1.27.0",
    "go 1.26rc1",
    "toolchain default",
    "toolchain go1",
    'use (\n "m" ',
    "godebug (",
    "replace ()",
  ]) {
    const startIndex = before.length + 1;
    checkEdits(
      `${before}/`,
      [
        { startIndex, insert: "/" },
        { startIndex, deleteCount: 1 },
      ],
      (root, source) => {
        assert.equal(root.hasError, false, source);
        assert.equal(
          root.descendantsOfType("invalid_syntax").length,
          0,
          source,
        );
        const complete = source.endsWith("//");
        const marker = root.descendantsOfType(
          complete ? "comment" : "comment_prefix",
        );
        assert.deepEqual(
          marker.map((n) => [n.startIndex, n.text]),
          [[before.length, complete ? "//" : "/"]],
          source,
        );
        if (!complete) assert.equal(marker[0].parent.type, "incomplete_syntax");
      },
    );
  }
});

test("A final slash joins the word before it only when a letter follows", () => {
  for (const [before, word] of [
    ["use", "use/x"],
    ["x y", "y/x"],
    ["use ./m x", "x/x"],
    ["go 1.27rc", "/x"],
    ["go x", "x/x"],
    ["toolchain go", "go/x"],
    ["replace a v =", "=/x"],
  ]) {
    const startIndex = before.length + 1;
    checkEdits(
      `${before}/`,
      [
        { startIndex, insert: "x" },
        { startIndex, deleteCount: 1, insert: "/" },
        { startIndex, deleteCount: 1 },
      ],
      (root, source) => {
        assert.equal(root.hasError, false, source);
        const node = root.namedDescendantForIndex(before.length);
        if (source.endsWith("x")) {
          assert.equal(node.text, word, source);
          return;
        }
        assert.deepEqual(
          [node.type, node.text],
          source.endsWith("//") ? ["comment", "//"] : ["comment_prefix", "/"],
          source,
        );
      },
    );
  }
});

test("Editing an escape before a colon changes the target kind and the required version", () => {
  const initial = String.raw`replace m => "\x43:dir"`;
  const startIndex = initial.indexOf("x43");
  checkEdits(
    initial,
    [
      { startIndex, deleteCount: 3, insert: "t" },
      { startIndex, deleteCount: 1, insert: "x43" },
    ],
    (root, source) => {
      const drive = source === initial;
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.equal(root.hasError, false);
      assert.equal(
        spec.childForFieldName("new_path").type,
        drive ? "file_path" : "module_path",
      );
      assert.deepEqual(
        issues(root),
        drive
          ? []
          : [
              [
                "replace_spec",
                "incomplete_syntax",
                "missing_version",
                source.length,
                source.length,
              ],
            ],
      );
    },
  );
});

test("Only arrows outside a quoted target or a comment can restore the old path", () => {
  const initial = 'replace => "./x => y" // =>\nuse ./m';
  const startIndex = initial.indexOf('"');
  for (const insert of ["=> ", "v1.0.0 => ", '"v1.0.0"=> ']) {
    checkEdits(
      initial,
      [
        { startIndex, insert },
        { startIndex, deleteCount: insert.length },
      ],
      (root, source) => {
        const spec = root.firstNamedChild.childForFieldName("spec");
        assert.equal(root.hasError, false, source);
        assert.equal(
          spec.childForFieldName("old_path")?.text,
          source === initial ? undefined : "=>",
          source,
        );
        assert.equal(spec.childForFieldName("new_path").text, '"./x => y"');
        assert.deepEqual(
          issues(root),
          source === initial
            ? [["replace_spec", "invalid_syntax", "missing_module_path", 8, 8]]
            : [],
          source,
        );
        assert.equal(root.lastNamedChild.text, "use ./m");
      },
    );
  }
});

test("A version after an opening parenthesis makes it a replacement path", () => {
  const initial = "replace a => ( v1.0.0\nuse ./m";
  const startIndex = initial.indexOf("(") + 1;
  checkEdits(
    initial,
    [
      { startIndex, deleteCount: 7 },
      { startIndex, insert: " v1.0.0" },
    ],
    (root, source) => {
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.equal(root.hasError, false);
      assert.equal(root.lastNamedChild.text, "use ./m");
      assert.equal(
        spec.childForFieldName("new_path")?.text,
        source === initial ? "(" : undefined,
      );
      assert.equal(
        spec.childForFieldName("new_version")?.text,
        source === initial ? "v1.0.0" : undefined,
      );
      assert.deepEqual(
        issues(root),
        source === initial
          ? []
          : [
              [
                "replace_spec",
                "invalid_syntax",
                "unexpected_argument",
                startIndex - 1,
                startIndex,
              ],
            ],
      );
    },
  );
});

test("A leading arrow can still become the old path until a line terminator", () => {
  for (const version of ["", " branch", ' "v1.2.3"', ' "\\x761"']) {
    const initial = `replace =>${version}`;
    const startIndex = initial.length;
    checkEdits(
      initial,
      [
        { startIndex, insert: "\n" },
        { startIndex, deleteCount: 1, insert: " => ./local" },
      ],
      (root, source) => {
        assert.equal(root.hasError, false, source);
        const spec = root.firstNamedChild.childForFieldName("spec");
        if (source.endsWith("./local")) {
          assert.equal(spec.childForFieldName("old_path").text, "=>");
          assert.deepEqual(issues(root), []);
          return;
        }
        const outcome = source.endsWith("\n")
          ? "invalid_syntax"
          : "incomplete_syntax";
        assert.deepEqual(
          issues(root),
          [
            ["replace_spec", outcome, "missing_module_path", 8, 8],
            [
              "replace_spec",
              outcome,
              version ? "missing_version" : "missing_replacement",
              startIndex,
              startIndex,
            ],
          ],
          source,
        );
      },
    );
  }
});

test("A directory can become the source version until an extra word rules out the arrow", () => {
  for (const path of ["./loca", '"./a b"']) {
    const initial = `replace => ${path}`;
    const startIndex = initial.length;
    const expected = [
      [["incomplete_syntax", "missing_module_path", ""]],
      [["invalid_syntax", "missing_module_path", ""]],
      [
        ["invalid_syntax", "missing_module_path", ""],
        ["invalid_syntax", "unexpected_argument", "x"],
      ],
      [
        ["incomplete_syntax", "missing_module_path", ""],
        ["incomplete_syntax", "unexpected_argument", "="],
      ],
      [],
    ];
    checkEdits(
      initial,
      [
        { startIndex, insert: "\n" },
        { startIndex, deleteCount: 1, insert: " x" },
        { startIndex: startIndex + 1, deleteCount: 1, insert: "=" },
        { startIndex: startIndex + 2, insert: "> ./b" },
      ],
      (root, source) => {
        assert.equal(root.hasError, false, source);
        const spec = root.firstNamedChild.childForFieldName("spec");
        const completed = source.endsWith("./b");
        assert.equal(
          spec.childForFieldName("old_path")?.text,
          completed ? "=>" : undefined,
          source,
        );
        assert.equal(
          spec.childForFieldName("old_version")?.text,
          completed ? path : undefined,
          source,
        );
        assert.equal(
          spec.childForFieldName("new_path").text,
          completed ? "./b" : path,
          source,
        );
        assert.deepEqual(
          root
            .descendantsOfType("syntax_issue")
            .map((node) => [
              node.firstNamedChild.type,
              node.firstNamedChild.firstNamedChild.type,
              node.text,
            ]),
          expected.shift(),
          source,
        );
      },
    );
    assert.equal(expected.length, 0);
  }
});

test("A word that touches an arrow becomes the source version once another arrow follows", () => {
  for (const { target, extras, outcome, damage } of [
    { target: "./loca", extras: [], outcome: "incomplete_syntax", damage: [] },
    {
      target: '"./loca"',
      extras: [],
      outcome: "invalid_syntax",
      damage: ["invalid_quote", "invalid_quote"],
    },
    {
      target: '"./loca"',
      extras: ['"x"', '"y"'],
      outcome: "invalid_syntax",
      damage: [
        "invalid_quote",
        "invalid_quote",
        "invalid_quote",
        "invalid_quote",
      ],
    },
  ]) {
    const word = `=>${target}${extras.join("")}`;
    const initial = `replace a ${word}`;
    const startIndex = initial.length;
    const unexpected = extras.map(() => [
      "invalid_syntax",
      "unexpected_argument",
    ]);
    const expected = [
      [[outcome, "missing_space"], ...unexpected],
      [["invalid_syntax", "missing_space"], ...unexpected],
      [
        [outcome, "missing_space"],
        ...unexpected,
        ["incomplete_syntax", "unexpected_argument"],
      ],
      damage.map((reason) => ["invalid_syntax", reason]),
    ];
    checkEdits(
      initial,
      [
        { startIndex, insert: "\n" },
        { startIndex, deleteCount: 1, insert: " =" },
        { startIndex: startIndex + 2, insert: "> ./b" },
      ],
      (root, source) => {
        assert.equal(root.hasError, false, source);
        const spec = root.firstNamedChild.childForFieldName("spec");
        const completed = source.endsWith("./b");
        assert.deepEqual(
          ["old_version", "new_path"].map(
            (field) => spec.childForFieldName(field)?.text,
          ),
          completed ? [word, "./b"] : [undefined, target],
          source,
        );
        assert.deepEqual(
          root
            .descendantsOfType(["incomplete_syntax", "invalid_syntax"])
            .map((node) => [node.type, node.firstNamedChild.type]),
          expected.shift(),
          source,
        );
      },
    );
    assert.equal(expected.length, 0);
  }
});

test("A lone equals sign can become the source version until the line ends", () => {
  const initial = "replace a = ";
  const startIndex = initial.length;
  const expected = [
    [["incomplete_syntax", "invalid_arrow", "="]],
    [["invalid_syntax", "invalid_arrow", "="]],
    [],
  ];
  checkEdits(
    initial,
    [
      { startIndex, insert: "\n" },
      { startIndex, deleteCount: 1, insert: "=> ./b" },
    ],
    (root, source) => {
      assert.equal(root.hasError, false, source);
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.equal(
        spec.childForFieldName("old_version")?.text,
        source.endsWith("./b") ? "=" : undefined,
        source,
      );
      assert.deepEqual(
        root
          .descendantsOfType(["incomplete_syntax", "invalid_syntax"])
          .map((node) => [node.type, node.firstNamedChild.type, node.text]),
        expected.shift(),
        source,
      );
    },
  );
  assert.equal(expected.length, 0);
});

test("Extra words leave the arrow after them in place", () => {
  const initial = "replace a v1 x => ./b\nuse ./m";
  const symbol = initial.indexOf("=>");
  const expected = [
    ["old_version v1", "unexpected_argument x", "new_path ./b"],
    ["old_version v1", "unexpected_argument x", "missing_arrow "],
    ["old_version v1", "unexpected_argument x", "new_path ./b"],
    [
      "old_version v1",
      "unexpected_argument x",
      "invalid_arrow =",
      "new_path ./b",
    ],
  ];
  checkEdits(
    initial,
    [
      { startIndex: symbol, insert: "// " },
      { startIndex: symbol, deleteCount: 3 },
      { startIndex: symbol + 1, deleteCount: 1 },
    ],
    (root, source) => {
      assert.equal(root.hasError, false, source);
      assert.equal(root.lastNamedChild.type, "use_directive", source);
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.deepEqual(
        spec.children.flatMap((node, index) => {
          const field = spec.fieldNameForChild(index);
          if (field === "issue") {
            const reason = node.firstNamedChild.firstNamedChild;
            return [`${reason.type} ${reason.text}`];
          }
          return field && field !== "old_path" ? [`${field} ${node.text}`] : [];
        }),
        expected.shift(),
        source,
      );
    },
  );
  assert.equal(expected.length, 0);
});

test("An open parenthesis at the end of the target can still take a version", () => {
  const initial = "replace a => (";
  const startIndex = initial.length;
  checkEdits(
    initial,
    [
      { startIndex, insert: " " },
      { startIndex: startIndex + 1, insert: "v1.0.0" },
    ],
    (root, source) => {
      const spec = root.firstNamedChild.childForFieldName("spec");
      assert.equal(root.hasError, false);
      assert.equal(spec.childForFieldName("new_path").text, "(");
      assert.deepEqual(
        issues(root),
        source.endsWith("v1.0.0")
          ? []
          : [
              [
                "replace_spec",
                "incomplete_syntax",
                "missing_version",
                source.length,
                source.length,
              ],
            ],
      );
    },
  );
});
