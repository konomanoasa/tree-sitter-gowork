use konomanoasa_tree_sitter_gowork as grammar;
use tree_sitter::{Parser, Query, QueryCursor, StreamingIterator};

#[test]
fn parses_a_workspace_and_captures_its_path() {
  let source = "use ./m";
  let language = grammar::LANGUAGE.into();
  let mut parser = Parser::new();
  parser.set_language(&language).unwrap();
  assert_eq!(language.name(), Some("gowork"));
  let tree = parser.parse(source, None).unwrap();
  let root = tree.root_node();
  assert_eq!(root.kind(), "go_work");
  assert_eq!(root.byte_range(), 0..source.len());
  assert!(!root.has_error());
  assert!(grammar::NODE_TYPES.contains("\"go_work\""));
  let query = Query::new(&language, grammar::HIGHLIGHTS_QUERY).unwrap();
  let mut cursor = QueryCursor::new();
  let mut captures = cursor.captures(&query, root, source.as_bytes());
  let mut tokens = Vec::new();
  while let Some((matched, index)) = captures.next() {
    let capture = matched.captures()[*index];
    tokens.push((
      query.capture_names()[capture.index as usize],
      capture.node.utf8_text(source.as_bytes()).unwrap(),
    ));
  }
  assert_eq!(
    tokens,
    [("keyword.directive", "use"), ("string.special.path", "./m")]
  );
}
