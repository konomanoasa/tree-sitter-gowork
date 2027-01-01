#include "tree_sitter/parser.h"
#include "tokens.h"
#include <string.h>

static const enum Token none = TOKEN_COUNT;

static void advance(TSLexer *lexer) {
  lexer->advance(lexer, false);
}

static enum Token take(TSLexer *lexer, enum Token token) {
  advance(lexer);
  lexer->mark_end(lexer);
  return token;
}

static int32_t take_code_point(TSLexer *lexer) {
  const int32_t first = lexer->lookahead;
  advance(lexer);
  if (first < 0xd800 || first > 0xdfff) return first;
  const int32_t second = lexer->lookahead;
  if (first > 0xdbff || second < 0xdc00 || second > 0xdfff) return -1;
  advance(lexer);
  return 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
}

static bool blank(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r';
}

static void skip_blanks(TSLexer *lexer) {
  while (blank(lexer->lookahead)) advance(lexer);
}

static bool line_end(const TSLexer *lexer) {
  return lexer->lookahead == '\n' || lexer->eof(lexer);
}

static bool printable_character(int32_t c) {
  if (c < 128) return c > 32 && c < 127;
  return set_contains(printable, sizeof(printable) / sizeof(*printable), c);
}

static bool punctuation(int32_t c) {
  return c == '(' ||
    c == ')' ||
    c == '[' ||
    c == ']' ||
    c == '{' ||
    c == '}' ||
    c == ',';
}

static bool delimiter(const TSLexer *lexer) {
  return line_end(lexer) ||
    blank(lexer->lookahead) ||
    punctuation(lexer->lookahead);
}

static enum Token take_character(TSLexer *lexer, bool first, bool stray) {
  if (delimiter(lexer)) return none;
  const int32_t c = take_code_point(lexer);
  if (c == -1) return INVALID_ENCODING;
  if (c == '"' || c == '\'' || c == '`') return INVALID_QUOTE;
  if (c != '/')
    return printable_character(c) ? IDENTIFIER_TEXT : INVALID_CHARACTER;
  if (first && lexer->lookahead == '*') {
    advance(lexer);
    return INVALID_CHARACTER;
  }
  if (lexer->lookahead == '/' || lexer->lookahead == '*') return none;
  return stray && lexer->eof(lexer) ? none : IDENTIFIER_TEXT;
}

static bool damaged(enum Token piece) {
  return piece == INVALID_ENCODING || piece == INVALID_CHARACTER;
}

static bool inside_word(const bool *valid) {
  return valid[WORD_END] ||
    valid[STRAY_END] ||
    valid[EMPTY_VALUE] ||
    valid[MISSING_EQUALS] ||
    valid[MISSING_MINOR] ||
    valid[MISSING_PATCH] ||
    valid[MISSING_RELEASE_NUMBER];
}

static enum Token boundary(const bool *valid, bool eof) {
  if (valid[WORD_END]) return WORD_END;
  if (valid[STRAY_END]) return STRAY_END;
  if (valid[EMPTY_VALUE]) return EMPTY_VALUE;
  for (size_t i = 0; i < sizeof(missing) / sizeof(missing[0]); ++i) {
    if (valid[missing[i].invalid] || valid[missing[i].incomplete])
      return eof ? missing[i].incomplete : missing[i].invalid;
  }
  return eof ? UNFINISHED_MISSING_BLOCK_CLOSE : none;
}

static bool decimal_digit(int32_t c) {
  return c >= '0' && c <= '9';
}

static int hex_digit(int32_t c) {
  if (decimal_digit(c)) return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static void mark(TSLexer *lexer, const int32_t *decoded) {
  if (!decoded) lexer->mark_end(lexer);
}

static enum Token escape(TSLexer *lexer, int32_t *decoded) {
  advance(lexer);
  mark(lexer, decoded);
  if (line_end(lexer))
    return lexer->eof(lexer) ? UNFINISHED_INVALID_ESCAPE : INVALID_ESCAPE;
  static const char simple[128] = {
    ['a'] = '\a',
    ['b'] = '\b',
    ['f'] = '\f',
    ['n'] = '\n',
    ['r'] = '\r',
    ['t'] = '\t',
    ['v'] = '\v',
    ['\\'] = '\\',
    ['"'] = '"'
  };
  const int32_t c = lexer->lookahead;
  if (c >= 0 && c < 128 && simple[c]) {
    advance(lexer);
    mark(lexer, decoded);
    if (decoded) *decoded = simple[c];
    return SIMPLE_ESCAPE;
  }
  enum Token token = OCTAL;
  unsigned left = 3, bits = 3;
  if (c == 'x' || c == 'u' || c == 'U') {
    token = c == 'x' ? HEX : c == 'u' ? SHORT_UNICODE : LONG_UNICODE;
    left = c == 'x' ? 2 : c == 'u' ? 4 : 8;
    bits = 4;
    advance(lexer);
    mark(lexer, decoded);
  } else if (c < '0' || c > '7') {
    if (take_code_point(lexer) == -1) return ESCAPE_PREFIX;
    mark(lexer, decoded);
    return INVALID_ESCAPE;
  }
  uint64_t low = 0;
  for (; left; --left) {
    const int digit = hex_digit(lexer->lookahead);
    if (digit < 0 || digit >> bits) break;
    low = low << bits | (unsigned)digit;
    advance(lexer);
  }
  low <<= left * bits;
  const uint64_t high = low + ((uint64_t)1 << left * bits) - 1;
  const bool impossible = low > (token == OCTAL ? 0xff : 0x10ffff) ||
    (low >= 0xd800 && high <= 0xdfff);
  if (!left && !impossible) {
    if (decoded) *decoded = (int32_t)low;
    return token;
  }
  mark(lexer, decoded);
  if (impossible || decoded) return INVALID_ESCAPE;
  if (lexer->eof(lexer)) return UNFINISHED_INVALID_ESCAPE;
  return take_code_point(lexer) == -1 ? ESCAPE_PREFIX : INVALID_ESCAPE;
}

static enum Token content(TSLexer *lexer, bool comment) {
  if (!comment) {
    if (lexer->lookahead == '"') return none;
    if (lexer->lookahead == '\\') return escape(lexer, NULL);
  }
  const bool broken = take_code_point(lexer) == -1;
  const enum Token piece = broken ? INVALID_ENCODING
    : comment                     ? COMMENT_TEXT
                                  : STRING_TEXT;
  while (
    !line_end(lexer) &&
    (comment || (lexer->lookahead != '"' && lexer->lookahead != '\\'))
  ) {
    lexer->mark_end(lexer);
    if ((take_code_point(lexer) == -1) != broken) return piece;
  }
  lexer->mark_end(lexer);
  return piece;
}

static const int32_t argument_end = -2;

static int32_t argument_character(TSLexer *lexer, bool quoted) {
  const int32_t c = lexer->lookahead;
  if (quoted ? line_end(lexer) || c == '"' : delimiter(lexer))
    return argument_end;
  if (quoted && c == '\\') {
    int32_t decoded = 0;
    escape(lexer, &decoded);
    return decoded;
  }
  return take_code_point(lexer);
}

static bool separator(int32_t c) {
  return c == '/' || c == '\\';
}

static enum Token replacement(TSLexer *lexer) {
  const bool quoted = lexer->lookahead == '"';
  if (quoted) advance(lexer);
  const int32_t first = argument_character(lexer, quoted);
  if (!quoted && first == '/' && lexer->lookahead == '/')
    return MISSING_REPLACEMENT;
  if (separator(first)) return LOCAL;
  int32_t c = argument_character(lexer, quoted);
  if (first == '.') {
    if (c == '.') c = argument_character(lexer, quoted);
    return c == argument_end || separator(c) ? LOCAL : REMOTE;
  }
  const bool letter =
    (first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z');
  return letter && c == ':' ? LOCAL : REMOTE;
}

static bool skip_close(TSLexer *lexer) {
  skip_blanks(lexer);
  if (lexer->lookahead != ')') return false;
  advance(lexer);
  skip_blanks(lexer);
  return true;
}

static bool ends_line(TSLexer *lexer, bool eof, bool slash) {
  if (lexer->eof(lexer)) return eof;
  if (lexer->lookahead == '\n') return true;
  if (lexer->lookahead != '/') return false;
  advance(lexer);
  return lexer->eof(lexer) ? slash : lexer->lookahead == '/';
}

static enum Token open_parenthesis(TSLexer *lexer, const bool *valid) {
  take(lexer, PUNCTUATION_WORD);
  const bool pending = valid[LITERAL_VERSION] && !valid[MISSING_VERSION];
  const bool target = !skip_close(lexer) && valid[LOCAL];
  if (ends_line(lexer, !pending && !target, !target))
    return valid[BLOCK_OPEN] ? BLOCK_OPEN : STRAY_OPEN;
  return PUNCTUATION_WORD;
}

static void skip_word(TSLexer *lexer, bool first) {
  if (first && lexer->lookahead == '"') {
    advance(lexer);
    while (argument_character(lexer, true) != argument_end) {
    }
    if (!line_end(lexer)) advance(lexer);
  } else if (first && punctuation(lexer->lookahead)) {
    advance(lexer);
  } else {
    while (take_character(lexer, first, false) != none) first = false;
  }
  skip_blanks(lexer);
}

static bool take_arrow_start(TSLexer *lexer) {
  if (lexer->lookahead != '=') return false;
  advance(lexer);
  return lexer->lookahead == '>';
}

static enum Token leading_arrow(TSLexer *lexer) {
  if (lexer->lookahead == '/') return OMITTED_PATH;
  skip_blanks(lexer);
  const bool first = lexer->lookahead != '=';
  if (take_arrow_start(lexer)) return LITERAL_PATH;
  skip_word(lexer, first);
  if (take_arrow_start(lexer)) return LITERAL_PATH;
  return lexer->eof(lexer) ? UNFINISHED_OMITTED_PATH : OMITTED_PATH;
}

static enum Token joined_word(TSLexer *lexer) {
  const bool quoted = lexer->lookahead == '"';
  skip_word(lexer, false);
  const bool arrow = lexer->lookahead == '=';
  if (take_arrow_start(lexer)) return LITERAL_VERSION;
  return lexer->eof(lexer) && (arrow || !quoted) ? UNFINISHED_OMITTED_VERSION
                                                 : OMITTED_VERSION;
}

static enum Token incomplete_arrow(TSLexer *lexer, bool version) {
  lexer->mark_end(lexer);
  bool eof = lexer->eof(lexer);
  bool alone = true;
  bool text = true;
  enum Token piece;
  while ((piece = take_character(lexer, false, !version)) != none) {
    alone = false;
    text = text && piece == IDENTIFIER_TEXT;
    if (text) lexer->mark_end(lexer);
    if (damaged(piece)) return IDENTIFIER_TEXT;
  }
  if (version && !alone) return IDENTIFIER_TEXT;
  skip_blanks(lexer);
  if (lexer->lookahead == '=') return IDENTIFIER_TEXT;
  if (version) eof = lexer->eof(lexer);
  return eof ? UNFINISHED_INVALID_ARROW : INVALID_ARROW;
}

static enum Token equals_sign(TSLexer *lexer, const bool *valid) {
  if (!take_arrow_start(lexer))
    return valid[ARROW] ? incomplete_arrow(lexer, valid[LITERAL_VERSION])
                        : LITERAL_PATH;
  advance(lexer);
  if (valid[LITERAL_VERSION] && !delimiter(lexer)) return joined_word(lexer);
  if (valid[ARROW]) lexer->mark_end(lexer);
  const bool alone = take_character(lexer, false, false) == none;
  if (!valid[ARROW]) return alone ? leading_arrow(lexer) : LITERAL_PATH;
  return alone || !valid[JOINED_ARROW] ? ARROW : JOINED_ARROW;
}

static enum Token keyword(const char *text, size_t length, bool eof) {
  bool prefix = false;
  for (size_t i = 0; i < sizeof(keywords) / sizeof(keywords[0]); ++i) {
    const char *name = keywords[i].name;
    if (strncmp(name, text, length) != 0) continue;
    if (!name[length]) return keywords[i].token;
    prefix = true;
  }
  return prefix && eof ? UNFINISHED_UNKNOWN_DIRECTIVE : UNKNOWN_DIRECTIVE;
}

static bool release_name(const char *text, size_t length) {
  return length >= 4 && !memcmp(text, "go1.", 4);
}

static enum Token toolchain(const char *text, size_t length, bool eof) {
  if (release_name(text, length)) return TOOLCHAIN_NAME;
  static const char *const names[] = {"default", "go1"};
  bool prefix = false;
  for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); ++i) {
    if (strncmp(names[i], text, length) != 0) continue;
    if (!names[i][length]) return TOOLCHAIN_NAME;
    prefix = true;
  }
  return prefix && eof ? UNFINISHED_INVALID_TOOLCHAIN_NAME
                       : INVALID_TOOLCHAIN_NAME;
}

static bool lowercase(int32_t c) {
  return c >= 'a' && c <= 'z';
}

static enum Token version_part(TSLexer *lexer, const bool *valid) {
  const int32_t c = lexer->lookahead;
  if (c == '.' && valid[GO_DOT]) return take(lexer, GO_DOT);
  if (lowercase(c) && valid[RELEASE_KIND]) {
    while (lowercase(lexer->lookahead)) advance(lexer);
    lexer->mark_end(lexer);
    return RELEASE_KIND;
  }
  const enum Token number = valid[GO_MAJOR] ? GO_MAJOR
    : valid[GO_COMPONENT]                   ? GO_COMPONENT
                                            : RELEASE_NUMBER;
  if (!decimal_digit(c) || (c == '0' && valid[GO_MAJOR])) return none;
  advance(lexer);
  if (c == '0' && valid[GO_COMPONENT] && decimal_digit(lexer->lookahead))
    return none;
  while (decimal_digit(lexer->lookahead)) advance(lexer);
  lexer->mark_end(lexer);
  return number;
}

static enum Token word(TSLexer *lexer, const bool *valid, bool inside) {
  if (valid[INVALID_GO_VERSION]) {
    const enum Token part = version_part(lexer, valid);
    if (part != none) return part;
  }
  const bool classified = valid[UNKNOWN_DIRECTIVE] ||
    valid[INVALID_GO_VERSION] ||
    valid[TOOLCHAIN_NAME] ||
    valid[INVALID_SETTING];
  const bool extra = valid[ARROW] && !valid[LITERAL_VERSION];
  const bool stray = !(valid[IDENTIFIER_TEXT] || valid[WORD_REST]) ||
    extra ||
    valid[STRAY_END] ||
    valid[COMMENT_PREFIX] ||
    valid[INVALID_GO_VERSION] ||
    valid[TOOLCHAIN_NAME];
  char text[16];
  size_t length = 0;
  enum Token piece = none;
  bool mixed = false;
  bool release = false;
  int32_t c = 0;
  while (!valid[EQUALS] || lexer->lookahead != '=') {
    c = lexer->lookahead;
    enum Token kind =
      take_character(lexer, !inside && piece == none, stray && !release);
    if (kind == none) break;
    if (valid[WORD_REST]) kind = WORD_REST;
    if (kind == INVALID_QUOTE && !valid[INVALID_QUOTE]) kind = IDENTIFIER_TEXT;
    if (piece == none) piece = kind;
    if (kind != piece) {
      if (!classified || damaged(piece) || damaged(kind))
        return release ? RELEASE_TEXT : piece;
      mixed = true;
    }
    if (!mixed) lexer->mark_end(lexer);
    if (length < sizeof(text)) {
      text[length++] = c > 0 && c < 128 ? (char)c : '?';
      release = valid[TOOLCHAIN_NAME] && release_name(text, length);
    }
  }
  if (piece == none) {
    const bool final_slash = lexer->eof(lexer);
    if (final_slash && valid[COMMENT_PREFIX]) {
      lexer->mark_end(lexer);
      return COMMENT_PREFIX;
    }
    return final_slash && valid[STRAY_END]
      ? STRAY_END
      : boundary(valid, final_slash && extra);
  }
  if (!classified || damaged(piece)) return piece;
  const bool eof = lexer->eof(lexer) && c != '/';
  if (valid[UNKNOWN_DIRECTIVE]) return keyword(text, length, eof);
  if (valid[TOOLCHAIN_NAME]) return toolchain(text, length, eof);
  if (valid[INVALID_GO_VERSION]) return INVALID_GO_VERSION;
  if (mixed || piece == INVALID_QUOTE) return INVALID_SETTING;
  return valid[GODEBUG_KEY] ? GODEBUG_KEY : GODEBUG_VALUE;
}

static enum Token scan_token(TSLexer *lexer, const bool *valid) {
  if (valid[LEADING_SPACE] && blank(lexer->lookahead)) {
    skip_blanks(lexer);
    lexer->mark_end(lexer);
    return LEADING_SPACE;
  }
  const bool inside = inside_word(valid);
  const bool text = valid[COMMENT_TEXT] || valid[STRING_TEXT];
  if (!inside && !text)
    while (blank(lexer->lookahead)) lexer->advance(lexer, true);
  lexer->mark_end(lexer);
  if (valid[LINE_END] && line_end(lexer))
    return lexer->eof(lexer) ? LINE_END : take(lexer, LINE_END);
  if (inside ? delimiter(lexer) : line_end(lexer))
    return boundary(valid, lexer->eof(lexer));
  if (text) return content(lexer, valid[COMMENT_TEXT]);
  const int32_t c = lexer->lookahead;
  if (valid[OMITTED_SPACE])
    return valid[UNFINISHED_OMITTED_SPACE] && c != '"'
      ? UNFINISHED_OMITTED_SPACE
      : OMITTED_SPACE;
  if (c == ')' && valid[BLOCK_CLOSE]) return take(lexer, BLOCK_CLOSE);
  if (c == '(' && (valid[BLOCK_OPEN] || valid[STRAY_OPEN]))
    return open_parenthesis(lexer, valid);
  if (valid[LOCAL]) return replacement(lexer);
  if (c == '=') {
    if (valid[EQUALS]) return take(lexer, EQUALS);
    if (valid[ARROW] || valid[OMITTED_PATH]) return equals_sign(lexer, valid);
  }
  if (punctuation(c)) return take(lexer, PUNCTUATION_WORD);
  if (c == '"' && !inside) return none;
  return word(lexer, valid, inside);
}

void *tree_sitter_gowork_external_scanner_create(void) {
  return NULL;
}
void tree_sitter_gowork_external_scanner_destroy(void *payload) {
  (void)payload;
}
unsigned
tree_sitter_gowork_external_scanner_serialize(void *payload, char *buffer) {
  (void)payload;
  (void)buffer;
  return 0;
}
void tree_sitter_gowork_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  (void)payload;
  (void)buffer;
  (void)length;
}

bool tree_sitter_gowork_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  (void)payload;
  if (valid[ERROR_SENTINEL]) return false;
  const enum Token token = scan_token(lexer, valid);
  if (token == none || !valid[token]) return false;
  lexer->result_symbol = token;
  return true;
}
