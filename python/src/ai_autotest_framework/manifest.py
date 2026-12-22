"""Requirements and test-case manifest for admin UIs and generated docs."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .cli_options import option_string, parse_cli_options
from .model_view import load_model
from .requirements import read_epic_catalog, read_requirement_documents
from .text import diff_line, same_text


def build_requirements_manifest(config: dict[str, Any]) -> dict[str, Any]:
    paths = config["paths"]
    catalog = read_epic_catalog(paths["requirementsIndex"])
    documents = read_requirement_documents(paths["requirementsDir"], catalog)
    requirements = [requirement for document in documents for requirement in document["requirements"]]
    model = load_model(config)["model"]
    cases = [
        {
            "tc": item["id"],
            "table": item["table"],
            "title": item.get("title"),
            "epics": item.get("epics", []),
            "features": item.get("features", []),
            "reqs": item.get("reqs", []),
            "roles": item.get("roles", []),
            "steps": item.get("steps", []),
        }
        for item in model.get("tc", [])
    ]
    return {"version": 1, "documents": documents, "requirements": requirements, "cases": cases}


def write_requirements_manifest(manifest: dict[str, Any], out_path: str) -> None:
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def manifest_command(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    paths = config["paths"]
    out_path = os.path.abspath(option_string(options, "out") or paths["manifestJson"])
    manifest = build_requirements_manifest(config)
    text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    if options.get("check") is True:
        actual = Path(out_path).read_text(encoding="utf-8") if Path(out_path).exists() else None
        if not same_text(actual, text):
            print(f"Manifest is stale: {out_path}. Run `atf manifest`.", file=os.sys.stderr)
            line = diff_line(actual, text)
            if line:
                print(f"  {line}", file=os.sys.stderr)
            return 1
        print(f"Manifest is up to date: {out_path}")
        return 0
    write_requirements_manifest(manifest, out_path)
    print(
        f"Manifest: documents {len(manifest['documents'])}, requirements {len(manifest['requirements'])}, "
        f"cases {len(manifest['cases'])} → {out_path}"
    )
    return 0
