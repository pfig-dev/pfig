"""Conservative Python-path hints for graphs, without running import hooks."""

from __future__ import annotations

import os
import sys
from collections.abc import Sequence
from importlib.machinery import (
    BYTECODE_SUFFIXES,
    EXTENSION_SUFFIXES,
    SOURCE_SUFFIXES,
    BuiltinImporter,
    ExtensionFileLoader,
    FileFinder,
    FrozenImporter,
    ModuleSpec,
    SourceFileLoader,
    SourcelessFileLoader,
)
from zipimport import ZipImportError, zipimporter


class ModuleDiscovery:
    """One render's filesystem lookup. Never consult custom import hooks or load modules."""

    def __init__(self) -> None:
        self._paths = tuple(sys.path)
        self._finders: dict[str, FileFinder | zipimporter | None] = {}
        self._missing: dict[str, bool] = {}

    def is_missing(self, module: str) -> bool:
        """False also covers uncertainty, such as a package that could extend __path__."""
        if module not in self._missing:
            try:
                self._missing[module] = self._probe_missing(module)
            except (OSError, ValueError, ZipImportError):
                self._missing[module] = False
        return self._missing[module]

    def _finder(self, path: str) -> FileFinder | zipimporter | None:
        if path not in self._finders:
            if os.path.isdir(path or os.curdir):
                finder = FileFinder(
                    path or os.curdir,
                    (ExtensionFileLoader, EXTENSION_SUFFIXES),
                    (SourceFileLoader, SOURCE_SUFFIXES),
                    (SourcelessFileLoader, BYTECODE_SUFFIXES),
                )
            else:
                try:
                    finder = zipimporter(path)
                except ZipImportError:
                    finder = None
            self._finders[path] = finder
        return self._finders[path]

    def _probe_missing(self, module: str) -> bool:
        if module in sys.modules:
            return False
        paths: Sequence[str] = self._paths
        package_may_extend_path = False
        parts = module.split(".")
        for i, _ in enumerate(parts, 1):
            prefix = ".".join(parts[:i])
            spec = BuiltinImporter.find_spec(prefix) or FrozenImporter.find_spec(prefix)
            spec = spec or self._find_on_path(prefix, paths)
            if spec is None:
                return not package_may_extend_path
            if i == len(parts):
                return False
            if spec.submodule_search_locations is None:
                return False  # The module could register children dynamically.
            package_may_extend_path |= spec.loader is not None
            paths = spec.submodule_search_locations
        return False

    def _find_on_path(self, module: str, paths: Sequence[str]) -> ModuleSpec | None:
        namespace: list[str] = []
        for path in paths:
            if not isinstance(path, str) or (finder := self._finder(path)) is None:
                continue
            spec = finder.find_spec(module)
            if spec is None:
                continue
            if spec.loader is not None:
                return spec
            namespace.extend(spec.submodule_search_locations or ())
        if namespace:
            spec = ModuleSpec(module, loader=None, is_package=True)
            spec.submodule_search_locations = namespace
            return spec
        return None
