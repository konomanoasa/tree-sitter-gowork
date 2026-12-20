#include "tree_sitter/parser.h"
#include "tokens.h"
#include <string.h>

static const enum Token none = TOKEN_COUNT;

static void advance(TSLexer *lexer) {
  lexer->advance(lexer, false);
}

static bool surrogate(int32_t c) {
  return c >= 0xd800 && c <= 0xdfff;
}

static int32_t take_code_point(TSLexer *lexer) {
  const int32_t first = lexer->lookahead;
  advance(lexer);
  if (!surrogate(first)) return first;
  const int32_t second = lexer->lookahead;
  if (first > 0xdbff || second < 0xdc00 || second > 0xdfff) return -1;
  advance(lexer);
  return 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
}

static bool blank(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r';
}

static bool line_end(const TSLexer *lexer) {
  return lexer->lookahead == '\n' || lexer->eof(lexer);
}

static bool printable_character(int32_t c) {
  if (c < 128) return c > 32 && c < 127;
  return set_contains(printable, sizeof(printable) / sizeof(*printable), c);
}

static enum Token character_issue(int32_t c) {
  if (c == -1) return INVALID_ENCODING;
  return printable_character(c) ? none : INVALID_CHARACTER;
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

static bool quote(int32_t c) {
  return c == '"' || c == '\'' || c == '`';
}

static bool delimiter(const TSLexer *lexer) {
  return line_end(lexer) ||
    blank(lexer->lookahead) ||
    punctuation(lexer->lookahead);
}

static enum Token boundary(const TSLexer *lexer, const bool *valid) {
  if (valid[WORD_END]) return WORD_END;
  if (valid[GO_END]) return GO_END;
  if (valid[EMPTY_VALUE]) return EMPTY_VALUE;
  for (size_t i = 0; i < sizeof(missing) / sizeof(missing[0]); ++i) {
    if (valid[missing[i].invalid])
      return lexer->eof(lexer) ? missing[i].incomplete : missing[i].invalid;
  }
  if (valid[UNFINISHED_MISSING_BLOCK_CLOSE] && lexer->eof(lexer))
    return UNFINISHED_MISSING_BLOCK_CLOSE;
  return none;
}

static enum Token damaged_run(TSLexer *lexer, enum Token issue) {
  do {
    lexer->mark_end(lexer);
    int32_t c = lexer->lookahead;
    if (line_end(lexer) || blank(c) || (c > 32 && c < 127)) break;
  } while (character_issue(take_code_point(lexer)) == issue);
  return issue;
}

static int hex_digit(int32_t c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static enum Token escape(TSLexer *lexer, uint32_t *decoded) {
  advance(lexer);
  if (lexer->eof(lexer)) return UNFINISHED_INVALID_ESCAPE;
  const int32_t c = lexer->lookahead;
  if (c == '\n') return INVALID_ESCAPE;
  static const unsigned char simple[128] = {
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
  if (c >= 0 && c < 128 && simple[c]) {
    advance(lexer);
    if (decoded) *decoded = simple[c];
    return SIMPLE_ESCAPE;
  }
  enum Token token = OCTAL;
  unsigned count = 3, base = 8;
  if (c == 'x' || c == 'u' || c == 'U') {
    token = c == 'x' ? HEX : c == 'u' ? SHORT_UNICODE : LONG_UNICODE;
    count = c == 'x' ? 2 : c == 'u' ? 4 : 8;
    base = 16;
    advance(lexer);
  } else if (c < '0' || c > '7') {
    if (!decoded) lexer->mark_end(lexer);
    if (take_code_point(lexer) == -1) return ESCAPE_PREFIX;
    if (!decoded) lexer->mark_end(lexer);
    return INVALID_ESCAPE;
  }
  if (!decoded) lexer->mark_end(lexer);
  uint32_t value = 0;
  const uint32_t max = token == OCTAL ? 255 : 0x10ffff;
  for (unsigned i = 0; i < count; ++i) {
    int digit = hex_digit(lexer->lookahead);
    if (digit < 0 || (unsigned)digit >= base) {
      if (!decoded) lexer->mark_end(lexer);
      if (lexer->lookahead == -1 || lexer->lookahead >= 128)
        return take_code_point(lexer) == -1 ? ESCAPE_PREFIX : INVALID_ESCAPE;
      const unsigned shift = (count - i) * (base == 8 ? 3 : 4);
      const uint64_t low = (uint64_t)value << shift;
      const uint64_t high = low + ((uint64_t)1 << shift) - 1;
      return lexer->eof(lexer) &&
          low <= max &&
          !(low >= 0xd800 && high <= 0xdfff)
        ? UNFINISHED_INVALID_ESCAPE
        : INVALID_ESCAPE;
    }
    value = value * base + (unsigned)digit;
    advance(lexer);
  }
  if (value > max || (value >= 0xd800 && value <= 0xdfff)) {
    if (!decoded) lexer->mark_end(lexer);
    return INVALID_ESCAPE;
  }
  if (decoded) *decoded = value;
  return token;
}

static int32_t argument_character(TSLexer *lexer, bool quoted) {
  const int32_t c = lexer->lookahead;
  if (quoted ? line_end(lexer) || c == '"' : delimiter(lexer)) return -1;
  if (quoted && c == '\\') {
    uint32_t decoded = 0;
    escape(lexer, &decoded);
    return (int32_t)decoded;
  }
  return take_code_point(lexer);
}

static bool separator(int32_t c) {
  return c == '/' || c == '\\';
}

static bool opens_block(TSLexer *lexer, bool allow_eof) {
  while (blank(lexer->lookahead)) advance(lexer);
  if (lexer->eof(lexer)) return allow_eof;
  if (lexer->lookahead == '\n' || lexer->lookahead == ')') return true;
  if (lexer->lookahead != '/') return false;
  advance(lexer);
  return lexer->lookahead == '/' || (allow_eof && lexer->eof(lexer));
}

static enum Token replacement(TSLexer *lexer) {
  lexer->mark_end(lexer);
  if (lexer->lookahead == '(') {
    advance(lexer);
    return opens_block(lexer, false) ? MISPLACED_OPEN : REMOTE;
  }
  const bool quoted = lexer->lookahead == '"';
  if (quoted) advance(lexer);
  const int32_t first = argument_character(lexer, quoted);
  if (!quoted && first == '/' && lexer->lookahead == '/')
    return MISSING_REPLACEMENT;
  if (separator(first)) return LOCAL;
  if (first == '.') {
    int32_t c = argument_character(lexer, quoted);
    if (c == '.') c = argument_character(lexer, quoted);
    if (c == -1 || separator(c)) return LOCAL;
  } else if (
    ((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z')) &&
    argument_character(lexer, quoted) == ':'
  )
    return LOCAL;
  return REMOTE;
}

static enum Token content(TSLexer *lexer, bool comment) {
  if (line_end(lexer)) {
    return lexer->eof(lexer) ? UNFINISHED_MISSING_QUOTE : MISSING_QUOTE;
  }
  if (!comment) {
    if (lexer->lookahead == '"') return none;
    if (lexer->lookahead == '\\') return escape(lexer, NULL);
  }
  const enum Token text = comment ? COMMENT_TEXT : STRING_TEXT;
  bool any = false;
  do {
    if (lexer->lookahead == -1 || surrogate(lexer->lookahead)) {
      lexer->mark_end(lexer);
      if (take_code_point(lexer) == -1)
        return any ? text : damaged_run(lexer, INVALID_ENCODING);
    } else advance(lexer);
    any = true;
  } while (
    !line_end(lexer) &&
    (comment || (lexer->lookahead != '"' && lexer->lookahead != '\\'))
  );
  lexer->mark_end(lexer);
  return text;
}

static enum Token keyword(const char *text, size_t len, bool eof) {
  bool prefix = false;
  for (size_t i = 0; i < sizeof(keywords) / sizeof(keywords[0]); ++i) {
    const char *name = keywords[i].name;
    if (len > strlen(name) || memcmp(name, text, len) != 0) continue;
    if (!name[len]) return keywords[i].token;
    prefix = true;
  }
  return prefix && eof ? UNFINISHED_UNKNOWN_DIRECTIVE : UNKNOWN_DIRECTIVE;
}

static bool exact_toolchain(const char *text, size_t length) {
  return (length == 7 && !memcmp(text, "default", 7)) ||
    (length == 3 && !memcmp(text, "go1", 3));
}

static enum Token toolchain(const char *text, size_t length, bool eof) {
  if (
    exact_toolchain(text, length) || (length >= 4 && !memcmp(text, "go1.", 4))
  )
    return TOOLCHAIN_NAME;
  if (
    eof &&
    ((length < 7 && !memcmp(text, "default", length)) ||
      (length < 3 && !memcmp(text, "go1", length)))
  )
    return UNFINISHED_INVALID_TOOLCHAIN_NAME;
  return INVALID_TOOLCHAIN_NAME;
}

static bool decimal_digit(int32_t c) {
  return c >= '0' && c <= '9';
}

static enum Token leading_arrow(TSLexer *lexer) {
  while (blank(lexer->lookahead)) advance(lexer);
  if (lexer->lookahead == '"') {
    advance(lexer);
    while (!line_end(lexer) && lexer->lookahead != '"')
      argument_character(lexer, true);
    if (!line_end(lexer)) advance(lexer);
  } else if (punctuation(lexer->lookahead)) {
    advance(lexer);
  } else {
    if (lexer->lookahead == '=') {
      advance(lexer);
      if (lexer->lookahead == '>') return LITERAL_PATH;
    }
    while (!delimiter(lexer)) {
      const int32_t c = lexer->lookahead;
      advance(lexer);
      if (c == '/' && (lexer->lookahead == '/' || lexer->lookahead == '*'))
        return OMITTED_PATH;
    }
  }
  while (blank(lexer->lookahead)) advance(lexer);
  if (lexer->lookahead == '=') {
    advance(lexer);
    if (lexer->lookahead == '>') return LITERAL_PATH;
  }
  return lexer->eof(lexer) ? UNFINISHED_OMITTED_PATH : OMITTED_PATH;
}

static enum Token word(TSLexer *lexer, const bool *valid) {
  const bool head = valid[UNKNOWN_DIRECTIVE];
  char text[16];
  size_t length = 0;
  const bool setting = valid[GODEBUG_KEY] || valid[GODEBUG_VALUE];
  bool bad_setting = false;
  if (valid[INVALID_GO_VERSION]) {
    if (valid[GO_DOT] && lexer->lookahead == '.') {
      advance(lexer);
      return GO_DOT;
    }
    if (
      valid[RELEASE_KIND] && lexer->lookahead >= 'a' && lexer->lookahead <= 'z'
    ) {
      do {
        advance(lexer);
      } while (lexer->lookahead >= 'a' && lexer->lookahead <= 'z');
      return RELEASE_KIND;
    }
    if (
      (valid[GO_MAJOR] || valid[GO_COMPONENT] || valid[RELEASE_NUMBER]) &&
      decimal_digit(lexer->lookahead)
    ) {
      const bool zero = lexer->lookahead == '0';
      advance(lexer);
      if (
        valid[RELEASE_NUMBER] ||
        !zero ||
        (!valid[GO_MAJOR] && !decimal_digit(lexer->lookahead))
      ) {
        while (decimal_digit(lexer->lookahead)) advance(lexer);
        return valid[GO_MAJOR]  ? GO_MAJOR
          : valid[GO_COMPONENT] ? GO_COMPONENT
                                : RELEASE_NUMBER;
      }
      lexer->mark_end(lexer);
      text[length++] = '0';
    }
  }
  if ((valid[ARROW] || valid[OMITTED_PATH]) && lexer->lookahead == '=') {
    lexer->mark_end(lexer);
    advance(lexer);
    text[length++] = '=';
    if (lexer->lookahead == '>') {
      advance(lexer);
      text[length++] = '>';
      if (valid[ARROW]) lexer->mark_end(lexer);
      bool separated = delimiter(lexer);
      if (lexer->lookahead == '/') {
        advance(lexer);
        text[length++] = '/';
        separated = lexer->lookahead == '/' || lexer->lookahead == '*';
        if (separated && valid[OMITTED_PATH]) return OMITTED_PATH;
      }
      if (valid[ARROW]) return separated ? ARROW : JOINED_ARROW;
      if (separated) return leading_arrow(lexer);
    }
    lexer->mark_end(lexer);
    if (valid[ARROW] && lexer->eof(lexer)) return UNFINISHED_INVALID_ARROW;
  }
  while (!delimiter(lexer)) {
    const int32_t c = lexer->lookahead;
    if (valid[EQUALS] && c == '=' && !bad_setting) break;
    if (setting && quote(c)) bad_setting = true;
    if (valid[IDENTIFIER_TEXT] && quote(c)) break;
    if (c == '/') {
      lexer->mark_end(lexer);
      advance(lexer);
      if (lexer->eof(lexer)) {
        if (!length && valid[COMMENT_PREFIX]) {
          lexer->mark_end(lexer);
          return COMMENT_PREFIX;
        }
        if (!length && valid[GO_END]) return GO_END;
        if (valid[TOOLCHAIN_NAME] && exact_toolchain(text, length))
          return TOOLCHAIN_NAME;
      }
      if (lexer->lookahead == '/' || lexer->lookahead == '*') {
        if (length) break;
        if (valid[WORD_END]) return WORD_END;
        if (lexer->lookahead == '/') return boundary(lexer, valid);
        advance(lexer);
        lexer->mark_end(lexer);
        if (valid[INVALID_GO_VERSION]) return INVALID_GO_VERSION;
        if (valid[TOOLCHAIN_NAME]) return INVALID_TOOLCHAIN_NAME;
        if (setting) return INVALID_SETTING;
        return INVALID_CHARACTER;
      }
    } else {
      const enum Token issue = character_issue(take_code_point(lexer));
      if (issue != none) {
        if (!length) return damaged_run(lexer, issue);
        if (valid[DAMAGED_PREFIX]) return DAMAGED_PREFIX;
        break;
      }
    }
    if (length < sizeof(text)) text[length++] = c < 128 ? (char)c : '?';
    lexer->mark_end(lexer);
  }
  if (valid[ARROW] && !valid[IDENTIFIER_TEXT]) return INVALID_ARROW;
  if (head) return keyword(text, length, lexer->eof(lexer));
  if (valid[TOOLCHAIN_NAME]) return toolchain(text, length, lexer->eof(lexer));
  if (valid[INVALID_GO_VERSION]) return INVALID_GO_VERSION;
  if (bad_setting) return INVALID_SETTING;
  if (setting) return valid[GODEBUG_KEY] ? GODEBUG_KEY : GODEBUG_VALUE;
  return IDENTIFIER_TEXT;
}

static enum Token scan_token(TSLexer *lexer, const bool *valid) {
  const int32_t c = lexer->lookahead;
  if (valid[COMMENT_TEXT] && line_end(lexer)) return boundary(lexer, valid);
  if (valid[COMMENT_TEXT] || valid[STRING_TEXT])
    return content(lexer, valid[COMMENT_TEXT]);
  if (line_end(lexer)) return boundary(lexer, valid);
  if (valid[MISSING_EQUALS] && c != '=') return MISSING_EQUALS;
  if (
    (blank(c) || punctuation(c)) &&
    (valid[WORD_END] ||
      valid[GO_END] ||
      valid[EMPTY_VALUE] ||
      valid[MISSING_MINOR] ||
      valid[MISSING_PATCH] ||
      valid[MISSING_RELEASE_NUMBER])
  )
    return boundary(lexer, valid);
  if (blank(c)) {
    do {
      advance(lexer);
    } while (blank(lexer->lookahead));
    return SPACE;
  }
  if (c == ')' && valid[BLOCK_CLOSE]) {
    advance(lexer);
    return BLOCK_CLOSE;
  }
  if (c == '(' && valid[BLOCK_OPEN]) {
    advance(lexer);
    lexer->mark_end(lexer);
    if (opens_block(lexer, true)) return BLOCK_OPEN;
    return valid[PUNCTUATION_WORD] ? PUNCTUATION_WORD : INVALID_SETTING;
  }
  if (valid[OMITTED_SPACE]) return OMITTED_SPACE;
  if (valid[LOCAL]) return replacement(lexer);
  if (c == '(' && valid[MISPLACED_OPEN]) return MISPLACED_OPEN;
  if (valid[ARROW] && !valid[IDENTIFIER_TEXT])
    return c == '=' ? word(lexer, valid) : MISSING_ARROW;
  if (valid[EQUALS] && c == '=') {
    advance(lexer);
    return EQUALS;
  }
  if (
    valid[INVALID_GO_VERSION] ||
    valid[TOOLCHAIN_NAME] ||
    valid[GODEBUG_KEY] ||
    valid[GODEBUG_VALUE]
  ) {
    if (
      c == '"' &&
      (valid[GO_MAJOR] || valid[TOOLCHAIN_NAME] || valid[GODEBUG_KEY])
    )
      return none;
    if (punctuation(c)) {
      advance(lexer);
      if (valid[TOOLCHAIN_NAME]) return INVALID_TOOLCHAIN_NAME;
      return valid[INVALID_GO_VERSION] ? INVALID_GO_VERSION : INVALID_SETTING;
    }
    return word(lexer, valid);
  }
  if (
    !valid[IDENTIFIER_TEXT] &&
    !valid[INVALID_CHARACTER] &&
    !valid[UNKNOWN_DIRECTIVE] &&
    !(c == '/' && valid[COMMENT_PREFIX])
  )
    return none;
  if (punctuation(c)) {
    advance(lexer);
    return valid[PUNCTUATION_WORD] ? PUNCTUATION_WORD : UNKNOWN_DIRECTIVE;
  }
  if (c == '"' && valid[IDENTIFIER_TEXT] && !valid[WORD_END]) return none;
  if (quote(c) && valid[IDENTIFIER_TEXT]) {
    do {
      advance(lexer);
    } while (quote(lexer->lookahead));
    return INVALID_QUOTE;
  }
  return word(lexer, valid);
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
