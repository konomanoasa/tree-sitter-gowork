const directives = ["go", "toolchain", "godebug", "use", "replace"];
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
].map((name) => `missing_${name}`);
const issueTokens = [
  "invalid_encoding",
  "invalid_character",
  "invalid_quote",
  "unfinished_unknown_directive",
  "unfinished_missing_block_close",
  ...["invalid_escape", "invalid_toolchain_name", ...missing].flatMap(
    (name) => [name, `unfinished_${name}`],
  ),
];
const wordFaults = [
  "unknown_directive",
  "invalid_go_version",
  "invalid_setting",
  "invalid_arrow",
  "unfinished_invalid_arrow",
];
const issues = [
  ...issueTokens.map((name) => [name, finished(name), `_${name}`]),
  ...wordFaults.map((name) => [name, finished(name), `_${name}_word`]),
  ["unfinished_comment", "comment_prefix", "_comment_prefix"],
  ["omitted_space", "missing_space", "_omitted_space"],
  ["unfinished_omitted_space", "missing_space", "_unfinished_omitted_space"],
  ["omitted_path", "missing_module_path", "_omitted_path"],
  [
    "unfinished_omitted_path",
    "missing_module_path",
    "_unfinished_omitted_path",
  ],
  ["quoted_directive", "unknown_directive", "_quotation"],
  ["quoted_argument", "quoted_argument", "_quotation"],
  ["stray_open", "unexpected_argument", "_stray_open_value"],
  ["extra", "unexpected_argument", "_stray_value"],
  ["unfinished_extra", "unexpected_argument", "_stray_value"],
  ...[
    "unknown_directive",
    "invalid_go_version",
    "invalid_toolchain_name",
    "invalid_setting",
  ].map((reason) => [`isolated_${reason}`, reason, "_punctuation_word"]),
];

function finished(name) {
  return name.replace("unfinished_", "");
}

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

function trailingComment($) {
  return optional(choice($.comment, issue($, "unfinished_comment")));
}

function lines($, content) {
  return repeat(
    choice($._newline, seq(choice($.comment, content), $._line_end)),
  );
}

function block($, item) {
  return choice(
    seq(alias($._block_open, "("), $._block_end),
    seq(
      $._block_start,
      lines($, seq(item, trailingComment($))),
      choice($._block_end, issue($, "unfinished_missing_block_close")),
    ),
  );
}

function directive($, name, absence, argument) {
  return seq(
    keyword($, name),
    choice(
      seq($._word_end, choice(argument, problem($, absence))),
      seq($._stray_end, issue($, absence)),
    ),
  );
}

function blockDirective($, name, absence, item, blockItem = item) {
  return directive($, name, absence, choice(item, block($, blockItem)));
}

function unquotedDirective($, name, absence, argument) {
  return directive(
    $,
    name,
    absence,
    seq(choice(argument, issue($, "quoted_argument")), extra($)),
  );
}

function pieces($, faults) {
  return repeat1(
    choice($.identifier_text, ...faults.map((name) => issue($, name))),
  );
}

function word($, end) {
  return choice(
    alias($._punctuation_word, $.identifier_text),
    seq($._word_pieces, end),
  );
}

function unusableWord($, name) {
  return seq(choice($._word_pieces, issue($, name)), $._stray_end);
}

function versionPart($, name, part) {
  return choice(
    part,
    problem($, `missing_${name}`),
    unusableWord($, "invalid_go_version"),
  );
}

function finalVersion($, name, ...misplaced) {
  return choice(
    seq(choice(field(name, $.version), ...misplaced), extra($)),
    problem($, "missing_version"),
  );
}

function replaceSpec($, ...misplaced) {
  const arrow = alias($._arrow, "=>");
  const oldPath = field("old_path", $.module_path);
  const newPath = field("new_path", $.module_path);
  const directory = seq($._local, field("new_path", $.file_path));
  const target = choice(
    seq(choice(directory, ...misplaced), extra($)),
    seq(newPath, finalVersion($, "new_version", ...misplaced)),
  );
  return choice(
    seq(
      issue($, "omitted_path"),
      arrow,
      choice(target, issue($, "missing_replacement")),
    ),
    seq(
      oldPath,
      optional(seq(field("old_version", $.version), extra($))),
      choice(
        seq(
          $._replace_arrow,
          choice(target, problem($, "missing_replacement")),
        ),
        seq(
          issue($, "invalid_arrow"),
          choice(seq($._word_end, optional(target)), $._stray_end),
        ),
        seq(issue($, "unfinished_invalid_arrow"), $._word_end),
        ...misplaced.map((open) => seq(open, extra($))),
        problem($, "missing_arrow"),
      ),
    ),
    seq(
      choice(
        seq(issue($, "unfinished_omitted_path"), arrow),
        seq(
          oldPath,
          $._unfinished_omitted_version,
          arrow,
          problem($, "omitted_space"),
        ),
      ),
      choice(
        seq(
          choice(directory, seq(newPath, field("new_version", $.version))),
          optional(seq(extra($), issue($, "unfinished_extra"))),
        ),
        seq(newPath, issue($, "unfinished_missing_version")),
        issue($, "unfinished_missing_replacement"),
      ),
    ),
  );
}

export default grammar({
  name: "gowork",
  extras: () => [/[ \t\r]/],
  externals: ($) => [
    ...directives.map((name) => $[`_kw_${name}`]),
    $._leading_space,
    $._line_end,
    $._go_major,
    $._go_component,
    $._go_dot,
    $.release_kind,
    $._release_number,
    $.toolchain_name,
    $._release_text,
    $.godebug_key,
    $._equals,
    $.godebug_value,
    $._empty_value,
    $._block_open,
    $._block_close,
    $._arrow,
    $._joined_arrow,
    $._literal_path,
    $._literal_version,
    $._omitted_version,
    $._unfinished_omitted_version,
    $._local,
    $._remote,
    $.comment_text,
    $.identifier_text,
    $._stray_open,
    $._punctuation_word,
    $._word_rest,
    $._word_end,
    $._stray_end,
    $.string_text,
    $.simple_escape,
    $.escape_prefix,
    $._octal,
    $._hex,
    $._short_unicode,
    $._long_unicode,
    $._comment_prefix,
    $._omitted_space,
    $._unfinished_omitted_space,
    $._omitted_path,
    $._unfinished_omitted_path,
    ...[...issueTokens, ...wordFaults].map((name) => $[`_${name}`]),
    $._error_sentinel,
  ],
  rules: {
    go_work: ($) => seq(optional($._leading_space), lines($, $._line)),
    _newline: () => /\n/,
    _line: ($) =>
      choice(
        issue($, "unfinished_comment"),
        seq(
          choice(
            ...directives.map((name) => $[`${name}_directive`]),
            seq(
              choice(
                unusableWord($, "unknown_directive"),
                issue($, "isolated_unknown_directive"),
                issue($, "unfinished_unknown_directive"),
                issue($, "quoted_directive"),
              ),
              repeat($._stray_value),
            ),
          ),
          trailingComment($),
        ),
      ),
    _block_start: ($) =>
      seq(alias($._block_open, "("), trailingComment($), $._line_end),
    _block_end: ($) => seq(alias($._block_close, ")"), extra($)),
    comment: ($) =>
      seq("//", repeat(choice($.comment_text, issue($, "invalid_encoding")))),
    go_directive: ($) =>
      unquotedDirective(
        $,
        "go",
        "missing_go_version",
        choice(
          field("version", $.go_version),
          unusableWord($, "invalid_go_version"),
          issue($, "isolated_invalid_go_version"),
        ),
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
      choice($._stray_end, unusableWord($, "invalid_go_version")),
    toolchain_directive: ($) =>
      unquotedDirective(
        $,
        "toolchain",
        "missing_toolchain_name",
        choice(
          field("name", $.toolchain_name),
          $._damaged_name,
          problem($, "invalid_toolchain_name"),
          issue($, "isolated_invalid_toolchain_name"),
        ),
      ),
    godebug_directive: ($) =>
      blockDirective(
        $,
        "godebug",
        "missing_setting",
        field("spec", $.godebug_spec),
      ),
    godebug_spec: ($) => {
      const assignment = seq(
        alias($._equals, "="),
        choice(
          field("value", $.godebug_value),
          $._empty_value,
          seq(choice($._word_pieces, issue($, "invalid_setting")), $._word_end),
        ),
      );
      return seq(
        choice(
          assignment,
          seq(
            choice(
              field("key", $.godebug_key),
              $._word_pieces,
              issue($, "invalid_setting"),
            ),
            choice(assignment, problem($, "missing_equals")),
          ),
          issue($, "isolated_invalid_setting"),
          issue($, "quoted_argument"),
        ),
        extra($),
      );
    },
    use_directive: ($) =>
      blockDirective($, "use", "missing_file_path", field("spec", $.use_spec)),
    use_spec: ($) => seq(field("path", $.file_path), extra($)),
    replace_directive: ($) =>
      blockDirective(
        $,
        "replace",
        "missing_module_path",
        field("spec", $.replace_spec),
        field("spec", alias($.block_replace_spec, $.replace_spec)),
      ),
    replace_spec: ($) => replaceSpec($, issue($, "stray_open")),
    block_replace_spec: ($) => replaceSpec($),
    _replace_arrow: ($) =>
      seq(
        optional($._omitted_version),
        choice(
          alias($._arrow, "=>"),
          seq(alias($._joined_arrow, "=>"), issue($, "omitted_space")),
        ),
      ),
    file_path: ($) => $._value,
    version: ($) => seq(optional($._literal_version), $._value),
    module_path: ($) =>
      seq(optional(choice($._literal_path, $._remote)), $._value),
    _quotation: ($) => $.interpreted_string,
    _value: ($) => choice($.identifier, $.interpreted_string),
    _stray_value: ($) =>
      choice(alias($.stray_identifier, $.identifier), $.interpreted_string),
    identifier: ($) => word($, $._word_end),
    stray_identifier: ($) => word($, $._stray_end),
    _stray_open_value: ($) => alias($.open_identifier, $.identifier),
    open_identifier: ($) => alias($._stray_open, $.identifier_text),
    _word_pieces: ($) =>
      pieces($, ["invalid_encoding", "invalid_character", "invalid_quote"]),
    _damaged_name: ($) => {
      const rest = pieces($, ["invalid_encoding", "invalid_character"]);
      return choice(
        seq(rest, $._stray_end),
        seq(alias($._release_text, $.identifier_text), rest, $._word_end),
      );
    },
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
    ...Object.fromEntries([
      ...wordFaults.map((name) => [
        `_${name}_word`,
        ($) => seq($[`_${name}`], optional($._word_rest)),
      ]),
      ...issues.flatMap(([name, reason, content]) => {
        const outcome = name.startsWith("unfinished_")
          ? "incomplete_syntax"
          : "invalid_syntax";
        return [
          [`_${name}_outcome`, ($) => alias($[content], $[reason])],
          [`_${name}_issue`, ($) => alias($[`_${name}_outcome`], $[outcome])],
        ];
      }),
    ]),
  },
});
