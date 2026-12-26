from __future__ import annotations

from pathlib import Path

from ai_autotest_framework.codegen import verify_generated_files, write_generated_files
from ai_autotest_framework.coverage import analyze as analyze_coverage
from ai_autotest_framework.graph import graph_page_for_case, graph_page_id, route_keys_by_case
from ai_autotest_framework.keys import key_of
from ai_autotest_framework.page_ast import page_file_stem
from ai_autotest_framework.text_model import format_text_model_table, load_text_model_dir, parse_text_model_file


def _table(table_id: str, node: str, kind: str, role: str, req: str, extra: str = "") -> str:
    return (
        f"# table: {table_id}\n"
        f"title: {table_id}\n"
        f"node: {node}\n"
        f"kind: {kind}\n"
        f"{extra}"
        f"role: {role}\n\n"
        f"## tc1: {table_id} [{req}]\n"
        "- открыть раздел\n"
        f"  => раздел открыт [{req}]\n"
    )


def _write_role_model(tmp_path: Path) -> Path:
    (tmp_path / "guest.graph.md").write_text(
        """# graph: guest
role: гость
start: root
after-auth: entry

## node: root
title: Главная
url: /
start: true

## node: entry
title: Вход
url: /login/<токен>
menu-source: false

## node: books
title: Книги
url: /books
menu: Книги

## edge: root-to-entry
from: root
to: entry
- открыть вход
""",
        encoding="utf-8",
    )
    (tmp_path / "student.graph.md").write_text(
        """# graph: student
role: ученик
start: root
after-auth: cabinet

## node: root
title: Главная
url: /
start: true

## node: cabinet
title: Кабинет
url: /cabinet
menu: Диалоги

## node: books
title: Книги
url: /books
menu: Книги

## node: abilities
title: Способности
url: /abilities
menu: Способности
""",
        encoding="utf-8",
    )
    tables = [
        ("guest.books.positive", "books", "positive", "гость", "ADC-TEST-01"),
        ("guest.books.negative", "books", "negative", "гость", "ADC-TEST-02"),
        ("student.books.positive", "books", "positive", "ученик", "ADC-TEST-03"),
        ("student.books.negative", "books", "negative", "ученик", "ADC-TEST-04"),
        ("student.cabinet.positive", "cabinet", "positive", "ученик", "ADC-TEST-05"),
        ("student.cabinet.negative", "cabinet", "negative", "ученик", "ADC-TEST-06"),
    ]
    for table_id, node, kind, role, req in tables:
        (tmp_path / f"{table_id}.model.md").write_text(
            _table(table_id, node, kind, role, req), encoding="utf-8"
        )
    return tmp_path


def _config(dirpath: Path) -> dict:
    return {
        "projectName": "test",
        "paths": {
            "root": str(dirpath),
            "e2eDir": str(dirpath),
            "requirementsDir": str(dirpath),
            "requirementsIndex": str(dirpath / "index.md"),
            "specsDir": str(dirpath / "specs"),
            "pagesDir": str(dirpath / "pages"),
            "testIdScanDirs": [],
        },
        "roles": [
            {"sheet": "Гость", "reqRole": "гость", "fixture": "guest"},
            {"sheet": "Ученик", "reqRole": "ученик", "fixture": "student"},
        ],
        "runtime": {
            "openImport": {"from": "e2e.page", "fn": "open"},
            "stepImport": "ai_autotest_framework.runtime",
            "dataImport": "ai_autotest_framework.runtime",
            "pageImport": "ai_autotest_framework.runtime",
            "pagesImport": "pages",
            "pageFixture": "page",
            "baseFixtures": ["page"],
        },
    }


def _table_pages(model: dict) -> dict[str, dict[str, set[str]]]:
    pages: dict[str, dict[str, set[str]]] = {}
    for item in model["tc"]:
        entry = pages.setdefault(item["table"], {"action": set(), "check": set()})
        for step in item.get("steps", []):
            entry["action"].add(key_of(step))
            for exp in step.get("expects", []):
                entry["check"].add(key_of(exp))
    return pages


def test_role_graphs_attach_tables_by_role_and_isolate_routes(tmp_path):
    loaded = load_text_model_dir(str(_write_role_model(tmp_path)))
    assert loaded["problems"] == []
    model = loaded["model"]
    assert model["format"] == "graph"
    assert "graph" not in model
    assert [item["id"] for item in model["graphs"]] == ["guest", "student"]
    assert [item["roles"] for item in model["graphs"]] == [["гость"], ["ученик"]]
    tables = {item["id"]: item for item in model["tables"]}
    assert tables["guest.books.positive"]["graph"] == "guest"
    assert tables["student.books.positive"]["graph"] == "student"
    guest_graph = next(item for item in model["graphs"] if item["id"] == "guest")
    student_graph = next(item for item in model["graphs"] if item["id"] == "student")
    assert guest_graph["routes"]["books"]
    assert student_graph["routes"]["abilities"]
    assert "abilities" not in guest_graph["routes"]
    routes = route_keys_by_case(model)
    assert routes["guest.books.positive.tc1"]["graph"] == "guest"
    assert routes["student.books.positive.tc1"]["graph"] == "student"
    assert routes["guest.books.positive.tc1"]["actions"]
    assert graph_page_for_case(model, "guest.books.positive.tc1") == {
        "graphId": "guest",
        "pageId": "guest_graph",
    }
    assert graph_page_for_case(model, "student.books.positive.tc1") == {
        "graphId": "student",
        "pageId": "student_graph",
    }
    guest_table = tables["guest.books.positive"]
    guest_cases = [item for item in model["tc"] if item["table"] == guest_table["id"]]
    assert "\ngraph:" not in format_text_model_table(guest_table, guest_cases)


def test_common_graph_keeps_model_graph_and_exposes_graphs(tmp_path):
    (tmp_path / "app.graph.md").write_text(
        """# graph: app
start: root

## node: root
title: Root
url: /
start: true

## node: books
title: Books
url: /books
menu: Books
""",
        encoding="utf-8",
    )
    (tmp_path / "books.positive.model.md").write_text(
        _table("books.positive", "books", "positive", "user", "ADC-TEST-01"), encoding="utf-8"
    )
    (tmp_path / "books.negative.model.md").write_text(
        _table("books.negative", "books", "negative", "user", "ADC-TEST-02"), encoding="utf-8"
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    assert loaded["model"]["graph"]["id"] == "app"
    assert loaded["model"]["graphs"] == [loaded["model"]["graph"]]
    assert loaded["model"]["tables"][0]["graph"] == "app"


def test_role_conflicts_and_common_mix_are_problems(tmp_path):
    conflict_dir = tmp_path / "conflict"
    conflict_dir.mkdir()
    for name in ("a", "b"):
        (conflict_dir / f"{name}.graph.md").write_text(
            f"""# graph: {name}
role: ученик
start: root

## node: root
title: Root
url: /
start: true
""",
            encoding="utf-8",
        )
    conflict = load_text_model_dir(str(conflict_dir))
    assert any('role "ученик" is already declared' in item for item in conflict["problems"])

    mixed_dir = tmp_path / "mixed"
    mixed_dir.mkdir()
    (mixed_dir / "common.graph.md").write_text(
        """# graph: common
start: root

## node: root
title: Root
url: /
start: true
""",
        encoding="utf-8",
    )
    (mixed_dir / "student.graph.md").write_text(
        """# graph: student
role: ученик
start: root

## node: root
title: Root
url: /
start: true
""",
        encoding="utf-8",
    )
    mixed = load_text_model_dir(str(mixed_dir))
    assert any("has no role and cannot be combined" in item for item in mixed["problems"])


def test_multi_role_table_needs_explicit_graph_and_format_roundtrip(tmp_path):
    def make(root: Path, explicit: bool):
        root.mkdir()
        for graph_id, role in (("guest", "гость"), ("student", "ученик")):
            (root / f"{graph_id}.graph.md").write_text(
                f"""# graph: {graph_id}
role: {role}
start: root

## node: root
title: Root
url: /
start: true

## node: books
title: Books
url: /books
menu: Books
allow-single-kind: true
""",
                encoding="utf-8",
            )
        extra = "graph: student\n" if explicit else ""
        (root / "shared.model.md").write_text(
            _table("shared.books.positive", "books", "positive", "гость, ученик", "ADC-TEST-01", extra),
            encoding="utf-8",
        )
        return load_text_model_dir(str(root))

    ambiguous = make(tmp_path / "ambiguous", False)
    assert any("matches several graphs" in item for item in ambiguous["problems"])
    explicit = make(tmp_path / "explicit", True)
    assert explicit["problems"] == []
    shared = next(item for item in explicit["model"]["tables"] if item["id"] == "shared.books.positive")
    assert shared["graph"] == "student"
    assert shared["graphDeclared"] == "student"
    cases = [item for item in explicit["model"]["tc"] if item["table"] == shared["id"]]
    source = format_text_model_table(shared, cases)
    assert "\ngraph: student\n" in source
    reparsed = parse_text_model_file(source, "shared.model.md")
    assert reparsed["problems"] == []
    assert reparsed["table"]["graphDeclared"] == "student"
    assert "graph" not in reparsed["table"]


def test_cross_graph_link_is_rejected(tmp_path):
    for graph_id, role in (("guest", "гость"), ("student", "ученик")):
        (tmp_path / f"{graph_id}.graph.md").write_text(
            f"""# graph: {graph_id}
role: {role}
start: root

## node: root
title: Root
url: /
start: true

## node: books
title: Books
url: /books
menu: Books
""",
            encoding="utf-8",
        )
    (tmp_path / "student.books.positive.model.md").write_text(
        _table("student.books.positive", "books", "positive", "ученик", "ADC-TEST-03"), encoding="utf-8"
    )
    (tmp_path / "student.books.negative.model.md").write_text(
        _table("student.books.negative", "books", "negative", "ученик", "ADC-TEST-04"), encoding="utf-8"
    )
    (tmp_path / "guest.books.negative.model.md").write_text(
        _table("guest.books.negative", "books", "negative", "гость", "ADC-TEST-02"), encoding="utf-8"
    )
    (tmp_path / "guest.books.positive.model.md").write_text(
        """# table: guest.books.positive
title: guest.books.positive
node: books
kind: positive
role: гость

## tc1: links to another role [ADC-TEST-01]
- открыть раздел
  => раздел открыт [ADC-TEST-01]
  -> link: books | student.books.positive.tc1
""",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert any("links cannot cross graphs" in item for item in loaded["problems"])


def test_intermediate_route_nodes_in_execution_states(tmp_path):
    (tmp_path / "app.graph.md").write_text(
        """# graph: app
start: root

## node: root
title: Главная
url: /
start: true

## node: cabinet
title: Кабинет
url: /cabinet
menu: Диалоги

## node: takt
title: Такт
url: /takt/:id
menu-source: false

## edge: cabinet-to-takt
from: cabinet
to: takt
- открыть такт
""",
        encoding="utf-8",
    )
    (tmp_path / "cabinet.negative.model.md").write_text(
        _table("cabinet.negative", "cabinet", "negative", "user", "ADC-TEST-02"), encoding="utf-8"
    )
    (tmp_path / "cabinet.positive.model.md").write_text(
        """# table: cabinet.positive
title: cabinet.positive
node: cabinet
kind: positive
role: user

## tc1: Переход к такту [ADC-TEST-01]
- открыть раздел
  => раздел открыт [ADC-TEST-01]
  -> link: takt | takt.positive.tc1
""",
        encoding="utf-8",
    )
    (tmp_path / "takt.positive.model.md").write_text(
        _table("takt.positive", "takt", "positive", "user", "ADC-TEST-03"), encoding="utf-8"
    )
    (tmp_path / "takt.negative.model.md").write_text(
        _table("takt.negative", "takt", "negative", "user", "ADC-TEST-04"), encoding="utf-8"
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    model = loaded["model"]
    direct = next(item for item in model["executions"] if item["sourceCase"] == "takt.positive.tc1")
    assert [state["url"] for state in direct["states"]] == ["/", "/cabinet", "/takt/:id"]
    assert direct["path"] == ["Главная", "Кабинет", "Такт"]
    assert direct["segments"][0]["routeNodes"] == ["root", "cabinet", "takt"]
    linked = next(item for item in model["executions"] if item["sourceCase"] == "cabinet.positive.tc1")
    assert len(linked["segments"]) == 2
    assert [state["url"] for state in linked["states"]] == ["/", "/cabinet", "/takt/:id"]


def test_allow_start_tables_permits_decision_table_on_start_node(tmp_path):
    def make(root: Path, allowed: bool):
        root.mkdir()
        flag = "allow-start-tables: true\n" if allowed else ""
        (root / "app.graph.md").write_text(
            f"""# graph: app
start: root

## node: root
title: Landing
url: /
start: true
allow-single-kind: true
{flag}""",
            encoding="utf-8",
        )
        (root / "landing.positive.model.md").write_text(
            _table("landing.positive", "root", "positive", "guest", "ADC-TEST-01"),
            encoding="utf-8",
        )
        return load_text_model_dir(str(root))

    denied = make(tmp_path / "denied", False)
    assert any('start node "root" must have no decision tables' in item for item in denied["problems"])
    allowed = make(tmp_path / "allowed", True)
    assert allowed["problems"] == []
    assert allowed["model"]["executions"][0]["states"][0]["url"] == "/"


def test_table_route_reaches_static_predecessor_before_dynamic_node(tmp_path):
    (tmp_path / "app.graph.md").write_text(
        """# graph: app
start: root

## node: root
title: Главная
url: /
start: true

## node: cabinet
title: Кабинет
url: /cabinet
allow-single-kind: true

## node: diary
title: Дневник
url: /diary
menu-source: false

## node: takt
title: Такт
url: /takt/:id
menu-source: false
allow-single-kind: true

## edge: root-to-cabinet
from: root
to: cabinet
- Открыть кабинет #open-cabinet

## edge: root-to-diary
from: root
to: diary
- Открыть дневник #open-diary
""",
        encoding="utf-8",
    )
    (tmp_path / "cabinet.positive.model.md").write_text(
        """# table: cabinet.positive
node: cabinet
kind: positive
role: user

## tc1: Перейти к такту [ADC-TEST-01]
- Открыть кабинет
  => кабинет открыт [ADC-TEST-01]
  -> link: takt | takt.positive.tc1
""",
        encoding="utf-8",
    )
    (tmp_path / "takt.positive.model.md").write_text(
        """# table: takt.positive
node: takt
route: cabinet
kind: positive
role: user

## tc1: Открыть динамический такт [ADC-TEST-02]
- Открыть такт
  => такт открыт [ADC-TEST-02]

## tc2: Открыть такт из дневника [ADC-TEST-03]
route: diary
- Открыть такт из дневника
  => такт открыт [ADC-TEST-03]
""",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    table = next(item for item in loaded["model"]["tables"] if item["id"] == "takt.positive")
    assert table["route"] == "cabinet"
    direct = next(item for item in loaded["model"]["executions"] if item["sourceCase"] == "takt.positive.tc1")
    assert direct["segments"][0]["routeNodes"] == ["root", "cabinet"]
    assert [state["url"] for state in direct["states"]] == ["/", "/cabinet", "/takt/:id"]
    assert route_keys_by_case(loaded["model"])["takt.positive.tc1"]["actions"] == ["open-cabinet"]
    from_diary = next(item for item in loaded["model"]["executions"] if item["sourceCase"] == "takt.positive.tc2")
    assert from_diary["segments"][0]["routeNodes"] == ["root", "diary"]
    assert [state["url"] for state in from_diary["states"]] == ["/", "/diary", "/takt/:id"]
    assert next(item for item in loaded["model"]["tc"] if item["id"] == "takt.positive.tc2")["route"] == "diary"
    takt_cases = [item for item in loaded["model"]["tc"] if item["table"] == table["id"]]
    rendered = format_text_model_table(table, takt_cases)
    assert "## tc2: Открыть такт из дневника [ADC-TEST-03]\nroute: diary" in rendered
    linked = next(item for item in loaded["model"]["executions"] if item["sourceCase"] == "cabinet.positive.tc1")
    assert len(linked["segments"]) == 2
    assert linked["segments"][1]["routeNodes"] == ["cabinet"]
    assert [state["url"] for state in linked["states"]] == ["/", "/cabinet", "/takt/:id"]


def test_allow_single_kind_permits_node_without_negative_table(tmp_path):
    (tmp_path / "app.graph.md").write_text(
        """# graph: app
start: root

## node: root
title: Root
url: /
start: true

## node: outlook
title: Outlook
url: /outlook
menu: Outlook
allow-single-kind: true

## node: diary
title: Diary
url: /diary
menu: Diary
""",
        encoding="utf-8",
    )
    (tmp_path / "outlook.positive.model.md").write_text(
        _table("outlook.positive", "outlook", "positive", "user", "ADC-TEST-01"), encoding="utf-8"
    )
    (tmp_path / "diary.positive.model.md").write_text(
        _table("diary.positive", "diary", "positive", "user", "ADC-TEST-02"), encoding="utf-8"
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert not any('node "outlook" must have' in item for item in loaded["problems"])
    assert any('node "diary" must have at least one positive and one negative' in item for item in loaded["problems"])


def test_codegen_writes_and_verifies_every_graph_page(tmp_path):
    _write_role_model(tmp_path)
    loaded = load_text_model_dir(str(tmp_path))
    config = _config(tmp_path)
    model = loaded["model"]
    written = write_generated_files(model, config)
    names = {Path(item).name for item in written}
    assert "guest_graph.py" in names
    assert "student_graph.py" in names
    student_spec = tmp_path / "specs" / f"test_{page_file_stem('student.books.positive')}.py"
    guest_spec = tmp_path / "specs" / f"test_{page_file_stem('guest.books.positive')}.py"
    assert "student_graph" in student_spec.read_text(encoding="utf-8")
    assert "guest_graph" in guest_spec.read_text(encoding="utf-8")
    assert verify_generated_files(model, config) == []
    (tmp_path / "pages" / "student_graph.py").unlink()
    assert "missing graph Page Object: student_graph.py" in verify_generated_files(model, config)


def test_coverage_checks_the_graph_page_object_of_each_role(tmp_path):
    _write_role_model(tmp_path)
    loaded = load_text_model_dir(str(tmp_path))
    model = loaded["model"]
    requirements = {
        "ADC-TEST-01": {"kind": "UI", "visibility": "user"},
        "ADC-TEST-03": {"kind": "UI", "visibility": "user"},
    }
    pages = _table_pages(model)
    routes = route_keys_by_case(model)
    assert routes["guest.books.positive.tc1"]["graph"] == "guest"
    assert routes["student.books.positive.tc1"]["graph"] == "student"
    initial = analyze_coverage(requirements=requirements, model=model, pages=pages, statuses=None)
    rows = {row["code"]: row for row in initial["rows"]}
    assert rows["ADC-TEST-01"]["automated"] is False
    assert rows["ADC-TEST-03"]["automated"] is False
    with_guest = dict(pages)
    guest_route = routes["guest.books.positive.tc1"]
    with_guest[graph_page_id({"id": "guest"})] = {
        "action": set(guest_route["actions"]),
        "check": set(guest_route["checks"]),
    }
    after_guest = analyze_coverage(requirements=requirements, model=model, pages=with_guest, statuses=None)
    rows = {row["code"]: row for row in after_guest["rows"]}
    assert rows["ADC-TEST-01"]["automated"] is True
    assert rows["ADC-TEST-03"]["automated"] is False
    with_both = dict(with_guest)
    student_route = routes["student.books.positive.tc1"]
    with_both[graph_page_id({"id": "student"})] = {
        "action": set(student_route["actions"]),
        "check": set(student_route["checks"]),
    }
    after_both = analyze_coverage(requirements=requirements, model=model, pages=with_both, statuses=None)
    rows = {row["code"]: row for row in after_both["rows"]}
    assert rows["ADC-TEST-03"]["automated"] is True
