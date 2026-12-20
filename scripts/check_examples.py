#!/usr/bin/env python3
"""Parse every example in docs/examples with the real YAML and Jinja parsers.

The examples are Home Assistant YAML whose templates Home Assistant renders
with Jinja2, so a template that only looks right (or uses another language's
syntax) is caught here rather than in a live instance. Needs pyyaml and jinja2.
"""

import sys
from pathlib import Path

import yaml
from jinja2 import Environment

ROOT = Path(__file__).resolve().parent.parent
EXAMPLES = ROOT / "docs" / "examples"


def strings(node):
    """Every string in a parsed YAML document."""
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for key, value in node.items():
            yield from strings(key)
            yield from strings(value)
    elif isinstance(node, list):
        for value in node:
            yield from strings(value)


def main() -> int:
    env = Environment()
    failed = False
    files = sorted(EXAMPLES.glob("*.yaml")) + sorted(EXAMPLES.glob("*.yml"))
    for path in files:
        try:
            doc = yaml.safe_load(path.read_text())
        except yaml.YAMLError as err:
            print(f"{path}: YAML error: {err}")
            failed = True
            continue
        for text in strings(doc):
            # Every string is parsed as a template: plain text passes, and a
            # broken or unbalanced block is reported.
            try:
                env.parse(text)
            except Exception as err:  # jinja2.TemplateSyntaxError
                print(f"{path}: template error in {text!r}: {err}")
                failed = True
    if failed:
        return 1
    print(f"OK: {len(files)} example file(s) parsed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
