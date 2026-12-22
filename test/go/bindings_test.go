package tree_sitter_gowork_test

import (
	"testing"

	grammar "github.com/konomanoasa/tree-sitter-gowork/bindings/go"
	sitter "github.com/tree-sitter/go-tree-sitter"
)

func TestParsesGoWorkspaceUseDirective(t *testing.T) {
	source := []byte("use ./m")
	language := sitter.NewLanguage(grammar.Language())
	parser := sitter.NewParser()
	defer parser.Close()
	if err := parser.SetLanguage(language); err != nil {
		t.Fatal(err)
	}
	tree := parser.Parse(source, nil)
	if tree == nil {
		t.Fatal("parser returned no tree")
	}
	defer tree.Close()
	root := tree.RootNode()
	if root.Kind() != "go_work" || root.HasError() || root.Utf8Text(source) != string(source) {
		t.Fatalf("expected a complete go_work, got %s", root.ToSexp())
	}
}
