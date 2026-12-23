"""Imports inside functions and includes inside conditions fail only when that line runs, so check them all here."""
import ast
import importlib
from importlib.util import find_spec, resolve_name
from pathlib import Path

from jinja2 import meta

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = 'lecture_processor'


def _exists(module):
    try:
        return find_spec(module) is not None
    except ModuleNotFoundError:
        return False


def _missing_imports(path):
    package = '.'.join(path.relative_to(ROOT).with_suffix('').parts[:-1])
    for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
        if isinstance(node, ast.Import):
            wanted = [(alias.name, None) for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            module = resolve_name('.' * node.level + (node.module or ''), package) if node.level else node.module
            wanted = [(module, alias.name) for alias in node.names]
        else:
            continue
        for module, name in wanted:
            if module.split('.')[0] != PACKAGE:
                continue
            found = _exists(module) and (name in (None, '*') or _exists(f'{module}.{name}')
                                         or hasattr(importlib.import_module(module), name))
            if not found:
                yield f'{path.relative_to(ROOT)}:{node.lineno} {module}{"." + name if name else ""}'


def test_every_import_of_our_own_code_can_be_resolved():
    assert not [line for path in sorted((ROOT / PACKAGE).rglob('*.py')) for line in _missing_imports(path)]


def test_every_template_named_by_another_template_exists(app):
    env = app.jinja_env
    names = set(env.list_templates())
    missing = []
    for name in sorted(names):
        source = env.loader.get_source(env, name)[0]
        missing += [f'{name}: {used}' for used in meta.find_referenced_templates(env.parse(source))
                    if used is not None and used not in names]
    assert not missing
