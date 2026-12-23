"""Regression tests for the backlog items fixed in 0.2.1."""

from __future__ import annotations

from pathlib import Path

from ai_autotest_framework.app_source import extract_file_router_routes, scan_unit_requirement_refs
from ai_autotest_framework.page_ast import walk_files
from ai_autotest_framework.text_model import format_text_model_table, parse_text_model_file


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def test_format_text_model_table_preserves_empty_data():
    source = '# table: t\nrole: guest\n## tc1: x [AUTH-LOGIN-01]\n- step | ""\n  => ok | ""\n'
    parsed = parse_text_model_file(source, "t.model.md")
    assert parsed["problems"] == []
    assert parsed["cases"][0]["steps"][0]["data"] == ""
    assert parsed["cases"][0]["steps"][0]["expects"][0]["data"] == ""
    rendered = format_text_model_table(parsed["table"], parsed["cases"])
    assert '- step | ""' in rendered
    assert '  => ok | ""' in rendered
    reparsed = parse_text_model_file(rendered, "t.model.md")
    assert reparsed["problems"] == []
    assert reparsed["cases"][0]["steps"][0]["data"] == ""
    assert reparsed["cases"][0]["steps"][0]["expects"][0]["data"] == ""


def test_scan_unit_requirement_refs_accepts_at_req_without_colon(tmp_path):
    _write(
        tmp_path / "test_auth.py",
        "# @req AUTH-LOGIN-01\n"
        "def test_sign_in():\n"
        "    pass\n"
        "\n"
        "# req: AUTH-LOGIN-02\n"
        "def test_sign_out():\n"
        "    pass\n",
    )
    refs = scan_unit_requirement_refs([str(tmp_path)], str(tmp_path))
    assert [item["fnName"] for item in refs["AUTH-LOGIN-01"]] == ["test_sign_in"]
    assert [item["fnName"] for item in refs["AUTH-LOGIN-02"]] == ["test_sign_out"]


def test_file_router_routes_skip_api_route_files(tmp_path):
    routes = tmp_path / "routes"
    _write(routes / "login" / "page.tsx", "export default function Page() { return null; }\n")
    _write(routes / "api" / "route.ts", "export const GET = () => new Response();\n")
    _write(routes / "about" / "page.vue", "<template><div /></template>\n")
    assert extract_file_router_routes(str(routes)) == ["/about", "/login"]


def test_walk_files_uses_code_point_order(tmp_path):
    _write(tmp_path / "B.ts", "")
    _write(tmp_path / "a.ts", "")
    names = [Path(item).name for item in walk_files(str(tmp_path), ".ts")]
    assert names == ["B.ts", "a.ts"]
