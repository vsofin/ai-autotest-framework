"""The shipped Python examples stay valid: model, generated files, and gates."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from ai_autotest_framework import load_config, load_model, run_core_check, verify_generated_files

REPO_ROOT = Path(__file__).resolve().parents[2]
EXAMPLES = ["basic-py", "roles-py"]


@pytest.mark.parametrize("example", EXAMPLES)
def test_example_passes_the_static_pipeline(example: str) -> None:
    config = load_config(str(REPO_ROOT / "examples" / example / "atf.config.py"))
    loaded = load_model(config)
    assert loaded["problems"] == []

    drift = verify_generated_files(loaded["model"], config)
    assert drift == []

    report = run_core_check(config)
    assert report["ok"], report["problems"]
    summary = report["summary"]
    assert summary["automatedFull"] == summary["uiActive"]
    assert summary["weakChecks"] == 0
    assert summary["obligationsUncovered"] == 0
    assert summary["optimal"]["redundant"] == []
    assert summary["optimal"]["gaps"] == []


NODE_MODEL_SCRIPT = (
    "import { loadConfig } from './typescript/src/config.js';"
    "import { loadModel } from './typescript/src/model-view.js';"
    "const config = await loadConfig('examples/roles-ts/atf.config.mjs');"
    "const { model } = loadModel(config);"
    "process.stdout.write(JSON.stringify(model));"
)


def test_ts_and_py_models_are_equal() -> None:
    node = shutil.which("node")
    if not node or not (REPO_ROOT / "dist" / "index.js").exists():
        pytest.skip("node or the built dist is not available: the cross-port parity test is skipped")
    result = subprocess.run(
        [node, "--import", "tsx", "--input-type=module", "-e", NODE_MODEL_SCRIPT],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    ts_model = json.loads(result.stdout)
    py_model = load_model(load_config(str(REPO_ROOT / "examples" / "roles-py" / "atf.config.py")))["model"]
    assert py_model == ts_model
