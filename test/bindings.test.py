import unittest
from importlib.resources import files
from types import CapsuleType

import tree_sitter_gowork as grammar

from tree_sitter import Language, Parser, Query, QueryCursor


class BindingsTest(unittest.TestCase):
    def test_language_parses_source_and_exposes_highlight_captures(self):
        capsule = grammar.language()
        self.assertIsInstance(capsule, CapsuleType)
        language = Language(capsule)
        self.assertEqual(language.name, "gowork")
        source = b"use ./m"
        tree = Parser(language).parse(source)
        self.assertEqual(tree.root_node.type, "go_work")
        self.assertFalse(tree.root_node.has_error)
        self.assertEqual(tree.root_node.text, source)

        query = Query(language, grammar.HIGHLIGHTS_QUERY)
        captures = QueryCursor(query).captures(tree.root_node)
        self.assertEqual(
            [node.text for node in captures["keyword.directive"]], [b"use"]
        )
        self.assertEqual(
            [node.text for node in captures["string.special.path"]], [b"./m"]
        )

    def test_package_contains_python_type_files(self):
        package = files(grammar)
        for filename in ("binding.pyi", "py.typed"):
            with self.subTest(filename=filename):
                self.assertTrue(package.joinpath(filename).is_file())


if __name__ == "__main__":
    unittest.main()
