const directives = ["go", "toolchain", "godebug", "use", "replace"];
const faults = [
  "invalid_encoding",
  "invalid_character",
  "invalid_quote",
  "invalid_go_version",
  "invalid_setting",
];
const variableFaults = [
  "unknown_directive",
  "invalid_escape",
  "invalid_arrow",
  "invalid_toolchain_name",
];
const missing = [
  "file_path",
  "quote",
  "module_path",
  "version",
  "arrow",
  "replacement",
  "go_version",
  "minor",
  "patch",
  "release_number",
  "toolchain_name",
  "setting",
  "equals",
];
const problems = [
  ["comment_prefix", "incomplete_syntax", "comment_prefix"],
  ["omitted_space", "invalid_syntax", "missing_space"],
  ["omitted_path", "invalid_syntax", "missing_module_path"],
  ["unfinished_omitted_path", "incomplete_syntax", "missing_module_path"],
  [
    "unfinished_missing_block_close",
    "incomplete_syntax",
    "missing_block_close",
  ],
  ...faults.map((name) => [name, "invalid_syntax", name]),
  ...[...variableFaults, ...missing.map((name) => `missing_${name}`)].flatMap(
    (name) => [
      [name, "invalid_syntax", name],
      [`unfinished_${name}`, "incomplete_syntax", name],
    ],
  ),
];

function issue($, name) {
  return field("issue", alias($[`_${name}_issue`], $.syntax_issue));
}

function problem($, name) {
  return choice(issue($, name), issue($, `unfinished_${name}`));
}

function keyword($, name) {
  return alias($[`_kw_${name}`], name);
}

function extra($) {
  return repeat(issue($, "extra"));
}

function block($, item) {
  const line = choice($.comment, seq(item, optional($._comment)));
  const close = alias($._block_close, ")");
  const missing = issue($, "unfinished_missing_block_close");
  return seq(
    alias($._block_open, "("),
    choice(
      close,
      seq(
        optional($._comment),
        choice(
          missing,
          seq(
            $._newline,
            repeat(seq(optional(line), $._newline)),
            choice(close, seq(optional(line), missing)),
          ),
        ),
      ),
    ),
  );
}

function directive($, name, item, missing) {
  return seq(
    keyword($, name),
    choice(seq(block($, item), extra($)), item, problem($, missing)),
  );
}

function unquoted($, name, arg, missing) {
  return seq(
    keyword($, name),
    choice(arg, $._damaged_word, issue($, "quoted"), problem($, missing)),
    extra($),
  );
}

function versionPart($, name, part) {
  return choice(
    part,
    $._damaged_word,
    problem($, `missing_${name}`),
    issue($, "invalid_go_version"),
  );
}

export default grammar({
  name: "gowork",
  extras: ($) => [$._space],
  externals: ($) => [
    ...directives.map((name) => $[`_kw_${name}`]),
    $._space,
    $._go_major,
    $._go_component,
    $._go_dot,
    $.release_kind,
    $._release_number,
    $._go_end,
    $.toolchain_name,
    $.godebug_key,
    $._equals,
    $.godebug_value,
    $._empty_value,
    $._block_open,
    $._block_close,
    $._misplaced_open,
    $._literal_path,
    $._arrow,
    $._joined_arrow,
    $._local,
    $._remote,
    $.comment_text,
    $.identifier_text,
    $._punctuation_word,
    $._damaged_prefix,
    $._word_end,
    $.string_text,
    $.simple_escape,
    $.escape_prefix,
    $._octal,
    $._hex,
    $._short_unicode,
    $._long_unicode,
    ...problems.map(([name]) => $[`_${name}`]),
    $._error_sentinel,
  ],
  rules: {
    go_work: ($) =>
      seq(repeat(seq(optional($._line), $._newline)), optional($._line)),
    _newline: () => /\n/,
    _line: ($) =>
      choice(
        $._comment,
        seq(
          choice(
            ...directives.map((name) => $[`${name}_directive`]),
            seq(problem($, "unknown_directive"), repeat($._value)),
            seq($._damaged_word, repeat($._value)),
          ),
          optional($._comment),
        ),
      ),
    _comment: ($) => choice($.comment, issue($, "comment_prefix")),
    comment: ($) =>
      seq("//", repeat(choice($.comment_text, issue($, "invalid_encoding")))),
    go_directive: ($) =>
      unquoted(
        $,
        "go",
        choice(field("version", $.go_version), issue($, "invalid_go_version")),
        "missing_go_version",
      ),
    go_version: ($) => {
      const dot = alias($._go_dot, ".");
      const digits = (token) => alias(token, $.decimal_digits);
      const patch = seq(field("patch", digits($._go_component)), $._go_tail);
      const minor = seq(
        field("minor", digits($._go_component)),
        choice(seq(dot, versionPart($, "patch", patch)), $._go_tail),
      );
      return seq(
        field("major", digits($._go_major)),
        versionPart($, "minor", seq(dot, versionPart($, "minor", minor))),
      );
    },
    _go_tail: ($) =>
      choice(
        seq(
          $.release_kind,
          versionPart(
            $,
            "release_number",
            seq(
              field("number", alias($._release_number, $.decimal_digits)),
              $._go_finish,
            ),
          ),
        ),
        $._go_finish,
      ),
    _go_finish: ($) =>
      choice($._go_end, $._damaged_word, issue($, "invalid_go_version")),
    toolchain_directive: ($) =>
      unquoted(
        $,
        "toolchain",
        choice(
          field("name", $.toolchain_name),
          problem($, "invalid_toolchain_name"),
        ),
        "missing_toolchain_name",
      ),
    godebug_directive: ($) =>
      directive($, "godebug", field("spec", $.godebug_spec), "missing_setting"),
    godebug_spec: ($) => {
      const assignment = seq(
        alias($._equals, "="),
        choice(
          field("value", $.godebug_value),
          $._empty_value,
          $._damaged_word,
          issue($, "invalid_setting"),
        ),
      );
      return seq(
        choice(
          seq(
            field("key", $.godebug_key),
            choice(assignment, problem($, "missing_equals")),
          ),
          assignment,
          seq($._damaged_text, choice(assignment, $._word_end)),
          issue($, "quoted"),
          issue($, "invalid_setting"),
        ),
        extra($),
      );
    },
    use_directive: ($) =>
      directive($, "use", field("spec", $.use_spec), "missing_file_path"),
    use_spec: ($) => seq(field("path", $.file_path), extra($)),
    replace_directive: ($) =>
      directive(
        $,
        "replace",
        field("spec", $.replace_spec),
        "missing_module_path",
      ),
    replace_spec: ($) => {
      const separator = alias($._arrow, "=>");
      const arrow = choice(
        separator,
        seq(alias($._joined_arrow, "=>"), issue($, "omitted_space")),
      );
      const target = choice(
        seq($._local, field("new_path", $.file_path)),
        seq(
          $._remote,
          field("new_path", $.module_path),
          choice(
            field("new_version", $.version),
            $._unexpected_open,
            problem($, "missing_version"),
          ),
        ),
        $._unexpected_open,
        problem($, "missing_replacement"),
      );
      const source = seq(
        optional($._literal_path),
        field("old_path", $.module_path),
        optional(field("old_version", $.version)),
      );
      return choice(
        seq(
          choice(source, issue($, "omitted_path")),
          choice(
            seq(arrow, target),
            problem($, "missing_arrow"),
            problem($, "invalid_arrow"),
          ),
          extra($),
        ),
        seq(
          issue($, "unfinished_omitted_path"),
          separator,
          target,
          optional(issue($, "unfinished_extra")),
        ),
      );
    },
    _unexpected_open: ($) => seq($._misplaced_open, issue($, "extra")),
    file_path: ($) => $._value,
    version: ($) => $._value,
    module_path: ($) => $._value,
    _quoted_issue: ($) => alias($._quoted_outcome, $.invalid_syntax),
    _quoted_outcome: ($) => alias($._quoted_argument, $.quoted_argument),
    _quoted_argument: ($) => $.interpreted_string,
    _extra_issue: ($) => alias($._extra_outcome, $.invalid_syntax),
    _unfinished_extra_issue: ($) =>
      alias($._extra_outcome, $.incomplete_syntax),
    _extra_outcome: ($) => alias($._extra_argument, $.unexpected_argument),
    _extra_argument: ($) => $._value,
    _value: ($) => choice($.identifier, $.interpreted_string),
    identifier: ($) =>
      choice(
        alias($._punctuation_word, $.identifier_text),
        seq(repeat1($._word_piece), $._word_end),
      ),
    _word_piece: ($) =>
      choice(
        $.identifier_text,
        issue($, "invalid_encoding"),
        issue($, "invalid_character"),
        issue($, "invalid_quote"),
      ),
    _damaged_word: ($) => seq($._damaged_text, $._word_end),
    _damaged_text: ($) =>
      seq(
        optional(alias($._damaged_prefix, $.identifier_text)),
        choice(issue($, "invalid_encoding"), issue($, "invalid_character")),
        repeat($._word_piece),
      ),
    interpreted_string: ($) =>
      seq(
        '"',
        repeat(
          choice(
            $.string_text,
            $.simple_escape,
            $.escape_prefix,
            $.numeric_escape,
            problem($, "invalid_escape"),
            issue($, "invalid_encoding"),
          ),
        ),
        choice('"', problem($, "missing_quote")),
      ),
    numeric_escape: ($) =>
      choice(
        seq(
          alias($._octal, "\\"),
          field("digits", alias(/[0-7]{3}/, $.escape_digits)),
        ),
        seq(
          alias($._hex, "\\x"),
          field("digits", alias(/[0-9a-fA-F]{2}/, $.escape_digits)),
        ),
        seq(
          alias($._short_unicode, "\\u"),
          field("digits", alias(/[0-9a-fA-F]{4}/, $.escape_digits)),
        ),
        seq(
          alias($._long_unicode, "\\U"),
          field("digits", alias(/[0-9a-fA-F]{8}/, $.escape_digits)),
        ),
      ),
    ...Object.fromEntries(
      problems.flatMap(([token, outcome, reason]) => [
        [`_${token}_outcome`, ($) => alias($[`_${token}`], $[reason])],
        [`_${token}_issue`, ($) => alias($[`_${token}_outcome`], $[outcome])],
      ]),
    ),
  },
});
