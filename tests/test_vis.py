from __future__ import annotations

import importlib
import json
import sys
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

import pytest

from pfig import parse_pfig_source, validate_pfig
from pfig.execution import ValidationError
from pfig.vis import build_graph_view_model_for_uri, serve_graph


def test_build_graph_view_model_for_uri(tmp_path):
    config = tmp_path / "main.pfig"
    config.write_text(
        """
from collections import OrderedDict
model = OrderedDict()
__entrypoint__ = @model
""",
        encoding="utf-8",
    )

    vm = build_graph_view_model_for_uri(config, mode="reachable")

    assert vm["ok"] is True
    assert vm["mode"] == "reachable"
    assert {node["id"] for node in vm["nodes"]} == {"model", "__entrypoint__"}


def test_serve_graph_api_returns_graph_json(tmp_path):
    config = tmp_path / "main.pfig"
    config.write_text(
        """
from collections import OrderedDict
a = OrderedDict()
b = OrderedDict(x=@a)
__entrypoint__ = @b
""",
        encoding="utf-8",
    )
    server = serve_graph(config, mode="all", open_browser=False)
    try:
        with urllib.request.urlopen(f"{server.url}api/graph?mode=all", timeout=5) as res:
            payload = json.loads(res.read().decode("utf-8"))
    finally:
        server.shutdown()

    assert payload["ok"] is True
    assert payload["mode"] == "all"
    assert payload["supportsSourceReveal"] is False
    assert {"a", "b", "__entrypoint__"}.issubset({node["id"] for node in payload["nodes"]})


def test_mnist_graph_api_without_project_dependencies(monkeypatch):
    config = Path(__file__).resolve().parents[1] / "examples/mnist_mlp/main.pfig"
    runtime_imports = []
    original_import = importlib.import_module

    def import_without_project_dependencies(name, *args, **kwargs):
        if name.split(".")[0] in {"torch", "torchvision", "train"}:
            runtime_imports.append(name)
            raise ModuleNotFoundError(f"No module named '{name}'", name=name)
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(importlib, "import_module", import_without_project_dependencies)
    server = serve_graph(config, open_browser=False)
    try:
        for mode in ("reachable", "all"):
            with urllib.request.urlopen(f"{server.url}api/graph?mode={mode}", timeout=5) as res:
                graph = json.load(res)
            assert graph["ok"], graph.get("error")
            assert graph["validation"] == "structural"
            assert graph["mode"] == mode
            assert graph["entrypoint"] == "__entrypoint__"
            assert not graph["reachableUnavailable"]
            nodes = {node["id"]: node for node in graph["nodes"]}
            assert nodes["model"]["provider"]["callableFqn"] == "train.MLP"
            assert nodes["dataset"]["provider"]["callableFqn"] == "torchvision.datasets.MNIST"
            assert nodes["dataloader"]["provider"]["callableFqn"] == "torch.utils.data.DataLoader"
            kwargs = {row["name"]: row for row in nodes["optimizer"]["provider"]["kwargs"]}
            assert kwargs["optimizer_class"]["inlinePreview"] == "torch.optim.Adam"
            epochs = nodes["consts/epochs"]
            assert epochs["binding"]["valuePreview"] == "10"
            assert epochs["sourceFileUri"] == config.with_name("consts.pfig").as_uri()
            assert epochs["activeDefinition"]["uri"] == config.as_uri()
            assert epochs["flags"]["isOverridden"]
            assert nodes["train_loader"]["freshInstance"]["baseProviderId"] == "dataloader"
            assert {
                ("model", "trainer", "model"),
                ("optimizer", "trainer", "optimizer"),
                ("consts/epochs", "trainer", "epochs"),
                ("trainer", "__entrypoint__", "__binding__"),
            } <= {(e["source"], e["target"], e["targetPort"]) for e in graph["edges"]}
    finally:
        server.shutdown()

    assert runtime_imports == []
    with pytest.raises(ValidationError, match="No module named 'torch'"):
        validate_pfig(parse_pfig_source(config.read_text()), filename=str(config))
    assert runtime_imports == ["torch"]


def test_missing_module_hint_is_import_free_and_does_not_affect_diffs(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(tmp_path))
    package = tmp_path / "graph_probe_namespace"
    package.mkdir()
    (package / "found.py").write_text('raise RuntimeError("The viewer must not import me")\n')
    config = tmp_path / "main.pfig"
    config.write_text(
        "import graph_probe_namespace.found as found\n"
        "import graph_probe_namespace.missing\n"
        "from graph_probe_absent.sub import Factory\n"
        "available = found.Unchecked()\n"
        "absent = graph_probe_namespace.missing.Factory()\n"
        "nested = found.Unchecked(arg=Factory())\n"
        "builtin = dict()\n"
    )
    graph = build_graph_view_model_for_uri(config, compare_to=config)
    assert graph["ok"], graph.get("error")
    nodes = {node["id"]: node for node in graph["nodes"]}
    assert "missingModule" not in nodes["available"]["provider"]
    assert "missingModule" not in nodes["builtin"]["provider"]
    assert nodes["absent"]["provider"]["missingModule"] == "graph_probe_namespace.missing"
    (inline,) = [node for node in nodes.values() if node["kind"] == "inline_provider"]
    assert inline["provider"]["missingModule"] == "graph_probe_absent.sub"
    assert graph["diff"]["counts"] == {"added": 0, "modified": 0, "removed": 0}

    (package / "missing.py").touch()
    refreshed = build_graph_view_model_for_uri(config, compare_to=config)
    absent = next(node for node in refreshed["nodes"] if node["id"] == "absent")
    assert "missingModule" not in absent["provider"]
    assert refreshed["diff"]["counts"] == graph["diff"]["counts"]
    assert not any(name.startswith("graph_probe_") for name in sys.modules)


def test_module_hint_provenance_does_not_change_symbolic_diffs(tmp_path):
    base = tmp_path / "base.pfig"
    proposed = tmp_path / "proposed.pfig"
    body = "provider = lib.Factory(cfg={lib.KEY: 1})\n"
    base.write_text("from graph_probe_absent import sub as lib\n" + body)
    proposed.write_text("import graph_probe_absent.sub as lib\n" + body)
    graph = build_graph_view_model_for_uri(proposed, compare_to=base)
    assert graph["ok"], graph.get("error")
    assert graph["diff"]["counts"] == {"added": 0, "modified": 0, "removed": 0}
    assert graph["nodes"][0]["provider"]["missingModule"] == "graph_probe_absent.sub"


def test_graph_does_not_import_available_user_modules_or_evaluate_profiles(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(tmp_path))
    imported = tmp_path / "imported"
    constructed = tmp_path / "constructed"
    (tmp_path / "graph_side_effect_fixture.py").write_text(
        "from pathlib import Path\n"
        f"Path({str(imported)!r}).touch()\n"
        "def factory(**kwargs):\n"
        f"    Path({str(constructed)!r}).touch()\n"
    )
    child = tmp_path / "child.pfig"
    child.write_text("from graph_side_effect_fixture import factory\nbase = factory()\n")
    config = tmp_path / "main.pfig"
    config.write_text(
        'include "child.pfig" as child\nexternal options\n'
        "job = @child/base(options=@options)\n__entrypoint__ = @job.run\nunused = 1\n"
    )
    profile = tmp_path / "profile.pfig"
    profile.write_text(
        "from graph_side_effect_fixture import factory\noverride options = [factory()]\n"
    )
    for compare in (None, config):
        graph = build_graph_view_model_for_uri(
            config,
            profiles=[str(profile)],
            compare_to=compare,
            mode="all" if compare else "reachable",
        )
        assert graph["ok"], graph.get("error")
        nodes = {node["id"]: node for node in graph["nodes"]}
        assert ("unused" in nodes) == bool(compare)
        assert nodes["child/base"]["activeDefinition"]["uri"] == child.as_uri()
        assert (
            nodes["options"]["binding"]["valuePreview"] == "[graph_side_effect_fixture.factory()]"
        )
        if compare:
            assert graph["diff"]["counts"] == {"added": 0, "modified": 0, "removed": 0}
    assert "graph_side_effect_fixture" not in sys.modules
    assert not imported.exists()
    assert not constructed.exists()


def test_serve_graph_reveal_forwards_to_callback(tmp_path):
    config = tmp_path / "main.pfig"
    config.write_text("__entrypoint__ = 1\n", encoding="utf-8")
    seen = {}

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            seen["path"] = self.path
            self.send_response(204)
            self.end_headers()

    callback = ThreadingHTTPServer(("127.0.0.1", 0), Callback)
    thread = threading.Thread(target=callback.serve_forever, daemon=True)
    thread.start()
    server = serve_graph(
        config,
        open_browser=False,
        reveal_url=f"http://127.0.0.1:{callback.server_address[1]}/reveal?token=abc",
    )
    try:
        with urllib.request.urlopen(f"{server.url}api/graph", timeout=5) as res:
            payload = json.loads(res.read().decode("utf-8"))
        assert payload["supportsSourceReveal"] is True
        url = f"{server.url}api/reveal?uri={quote(config.as_uri(), safe='')}&line=2&character=4"
        with urllib.request.urlopen(url, timeout=5) as res:
            assert res.status == 204
    finally:
        server.shutdown()
        callback.shutdown()
        callback.server_close()
        thread.join(timeout=2)

    assert seen["path"].startswith("/reveal?token=abc&")
    assert "line=2" in seen["path"]
    assert "character=4" in seen["path"]


def test_vis_module_delegates_to_pfig_view(monkeypatch):
    from pfig.vis.__main__ import main

    seen = {}
    old_argv = sys.argv[:]

    def fake_cli_main():
        seen["argv"] = sys.argv[:]
        return 7

    monkeypatch.setattr("pfig.cli.main", fake_cli_main)

    assert main(["cfg.pfig", "--no-open"]) == 7
    assert seen["argv"][1:] == ["view", "cfg.pfig", "--no-open"]
    assert sys.argv == old_argv
