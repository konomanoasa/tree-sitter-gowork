#include "../src/tree_sitter/parser.h"
#include <assert.h>
#include <stddef.h>

typedef struct {
  TSLexer lexer;
  const wchar_t *input;
  size_t offset, start, end;
} MockLexer;

static void mock_advance(TSLexer *lexer, bool skip) {
  MockLexer *mock = (MockLexer *)lexer;
  assert(mock->input[mock->offset] != '\0');
  lexer->lookahead = mock->input[++mock->offset];
  if (skip) mock->start = mock->offset;
}

static void mock_mark_end(TSLexer *lexer) {
  MockLexer *mock = (MockLexer *)lexer;
  mock->end = mock->offset;
}

static bool mock_eof(const TSLexer *lexer) {
  return lexer->lookahead == '\0';
}

static MockLexer source(const wchar_t *input) {
  return (
    MockLexer
  ){.lexer =
      {.lookahead = input[0],
        .advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof},
    .input = input};
}

#include "../src/scanner.c"

static void comment_lookahead_leaves_both_slashes_for_the_comment(void) {
  MockLexer mock = source(L"m/a// note");
  bool valid[TOKEN_COUNT] = {[IDENTIFIER_TEXT] = true};
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == IDENTIFIER_TEXT);
  assert(mock.end == 3);
  assert(mock.offset == 4);
}

static void source_version_lookahead_stays_out_of_the_next_word(void) {
  bool valid[TOKEN_COUNT] = {
    [ARROW] = true,
    [JOINED_ARROW] = true,
    [LITERAL_VERSION] = true,
    [OMITTED_VERSION] = true,
    [UNFINISHED_OMITTED_VERSION] = true,
    [IDENTIFIER_TEXT] = true,
    [INVALID_ARROW] = true,
    [UNFINISHED_INVALID_ARROW] = true
  };
  MockLexer mock = source(L"=>x =>y");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LITERAL_VERSION);
  assert(mock.end == 0 && mock.offset == 5);
  mock = source(L"=>x// =>y");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == OMITTED_VERSION);
  assert(mock.end == 0 && mock.offset == 4);
  mock = source(L"= =>y");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == IDENTIFIER_TEXT);
  assert(mock.end == 1 && mock.offset == 2);
  mock = source(L"=>\"x y\" =>z");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == OMITTED_VERSION);
  assert(mock.end == 0 && mock.offset == 5);
  mock = source(L"=>x/*y =>z");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == OMITTED_VERSION);
  assert(mock.end == 0 && mock.offset == 4);
  mock = source(L"=x");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == IDENTIFIER_TEXT);
  assert(mock.end == 2 && mock.offset == 2);
  mock = source(L"=/*x");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == INVALID_ARROW);
  assert(mock.end == 1 && mock.offset == 2);
  mock = source(L"= y =>");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == INVALID_ARROW);
  assert(mock.end == 1 && mock.offset == 2);
}

static void a_final_slash_is_a_path_in_an_argument_slot(void) {
  MockLexer mock = source(L"/");
  bool valid[TOKEN_COUNT] = {[IDENTIFIER_TEXT] = true};
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == IDENTIFIER_TEXT);
  assert(mock.end == 1);
  mock = source(L"/");
  valid[COMMENT_PREFIX] = true;
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == COMMENT_PREFIX);
  assert(mock.end == 1);
}

static void numeric_escape_leaves_the_digits_for_the_grammar(void) {
  MockLexer mock = source(L"\\x6d");
  bool valid[TOKEN_COUNT] = {[STRING_TEXT] = true, [HEX] = true};
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == HEX);
  assert(mock.end == 2);
  assert(mock.offset == 4);
}

static void a_name_longer_than_every_keyword_remains_one_word(void) {
  MockLexer mock = source(L"toolchain-toolchain x");
  bool valid[TOKEN_COUNT] = {
    [UNKNOWN_DIRECTIVE] = true,
    [UNFINISHED_UNKNOWN_DIRECTIVE] = true,
    [IDENTIFIER_TEXT] = true
  };
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == UNKNOWN_DIRECTIVE);
  assert(mock.end == 19 && mock.offset == 19);
}

static void only_the_first_blanks_of_the_source_are_a_token(void) {
  bool valid[TOKEN_COUNT] = {
    [LEADING_SPACE] = true,
    [KW_USE] = true,
    [UNKNOWN_DIRECTIVE] = true,
    [IDENTIFIER_TEXT] = true
  };
  MockLexer mock = source(L" \tuse x");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LEADING_SPACE);
  assert(mock.start == 0 && mock.end == 2);
  valid[LEADING_SPACE] = false;
  mock = source(L" \tuse x");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == KW_USE);
  assert(mock.start == 2 && mock.end == 5);
}

static void a_line_ends_with_its_line_feed_or_with_nothing_at_eof(void) {
  const bool valid[TOKEN_COUNT] = {[LINE_END] = true, [COMMENT_PREFIX] = true};
  MockLexer mock = source(L" \r\nx");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LINE_END);
  assert(mock.start == 2 && mock.end == 3);
  mock = source(L" \t");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LINE_END);
  assert(mock.start == 2 && mock.end == 2);
}

static void missing_path_can_only_be_emitted_before_the_argument(void) {
  MockLexer mock = source(L"");
  bool valid[TOKEN_COUNT] = {
    [UNFINISHED_MISSING_FILE_PATH] = true,
    [MISSING_FILE_PATH] = true
  };
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == UNFINISHED_MISSING_FILE_PATH);
  assert(mock.offset == 0);
  valid[MISSING_FILE_PATH] = false;
  valid[UNFINISHED_MISSING_FILE_PATH] = false;
  assert(!tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
}

static void word_lookahead_distinguishes_split_and_isolated_surrogates(void) {
  bool valid[TOKEN_COUNT] = {
    [IDENTIFIER_TEXT] = true,
    [INVALID_CHARACTER] = true,
    [INVALID_ENCODING] = true
  };
  MockLexer mock = source(L"a\xd83d\xde00/b//");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == IDENTIFIER_TEXT);
  assert(mock.end == 5 && mock.offset == 6);
  mock = source(L"a\xd800!");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == IDENTIFIER_TEXT);
  assert(mock.end == 1 && mock.offset == 2);
  mock = source(L"\xd800\xd83d\xde00!");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == INVALID_ENCODING);
  assert(mock.end == 1 && mock.offset == 3);
  mock = source(L"\xdbff\xdfff\xdfff!");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == INVALID_CHARACTER);
  assert(mock.end == 2 && mock.offset == 3);
}

static void error_recovery_never_inserts_a_zero_width_token(void) {
  MockLexer mock = source(L"=");
  bool valid[TOKEN_COUNT];
  for (size_t i = 0; i < TOKEN_COUNT; ++i) valid[i] = true;
  assert(!tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.offset == 0);
}

static void arrow_lookahead_stops_before_the_target_or_comment(void) {
  bool valid[TOKEN_COUNT] =
    {[ARROW] = true, [JOINED_ARROW] = true, [IDENTIFIER_TEXT] = true};
  MockLexer mock = source(L"=>/dir");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == JOINED_ARROW);
  assert(mock.end == 2 && mock.offset == 3);
  mock = source(L"=>// comment");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == ARROW);
  assert(mock.end == 2 && mock.offset == 3);
  mock = source(L"=>/*x");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == ARROW);
  assert(mock.end == 2 && mock.offset == 3);
  mock = source(L"=>/");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == JOINED_ARROW);
  assert(mock.end == 2 && mock.offset == 3);
}

static void
leading_arrow_lookahead_leaves_the_entire_item_for_the_grammar(void) {
  bool valid[TOKEN_COUNT] =
    {[OMITTED_PATH] = true, [LITERAL_PATH] = true, [IDENTIFIER_TEXT] = true};
  MockLexer mock = source(L"=> v1 => ./b");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LITERAL_PATH);
  assert(mock.end == 0 && mock.offset == 7);
  mock = source(L"=> ( => b");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LITERAL_PATH);
  assert(mock.end == 0 && mock.offset == 6);
  mock = source(L"=> =( => b");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == OMITTED_PATH);
  assert(mock.end == 0 && mock.offset == 4);
  mock = source(L"=>// => ./b");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == OMITTED_PATH);
  assert(mock.end == 0 && mock.offset == 3);
}

static void empty_setting_value_ends_before_spaces_and_comments(void) {
  MockLexer mock = source(L"// note");
  bool valid[TOKEN_COUNT] = {[EMPTY_VALUE] = true, [GODEBUG_VALUE] = true};
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == EMPTY_VALUE);
  assert(mock.offset == 1 && mock.end == 0);
  mock = source(L" next");
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == EMPTY_VALUE);
  assert(mock.offset == 0);
}

static void a_control_run_stops_at_the_setting_delimiter(void) {
  MockLexer mock = source(L"\x01\x02=x");
  bool valid[TOKEN_COUNT] = {
    [IDENTIFIER_TEXT] = true,
    [INVALID_CHARACTER] = true,
    [INVALID_SETTING] = true,
    [GODEBUG_KEY] = true,
    [EQUALS] = true
  };
  assert(tree_sitter_gowork_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == INVALID_CHARACTER);
  assert(mock.offset == 2);
  assert(mock.lexer.lookahead == '=');
}

int main(void) {
  comment_lookahead_leaves_both_slashes_for_the_comment();
  a_final_slash_is_a_path_in_an_argument_slot();
  numeric_escape_leaves_the_digits_for_the_grammar();
  a_name_longer_than_every_keyword_remains_one_word();
  only_the_first_blanks_of_the_source_are_a_token();
  a_line_ends_with_its_line_feed_or_with_nothing_at_eof();
  missing_path_can_only_be_emitted_before_the_argument();
  word_lookahead_distinguishes_split_and_isolated_surrogates();
  error_recovery_never_inserts_a_zero_width_token();
  arrow_lookahead_stops_before_the_target_or_comment();
  leading_arrow_lookahead_leaves_the_entire_item_for_the_grammar();
  source_version_lookahead_stays_out_of_the_next_word();
  empty_setting_value_ends_before_spaces_and_comments();
  a_control_run_stops_at_the_setting_delimiter();
  return 0;
}
