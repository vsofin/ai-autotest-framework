"""Graph policy, edge expectations, case-level fields, role matrix, case states, diff, config."""

from __future__ import annotations

import copy
from pathlib import Path

import pytest

from ai_autotest_framework import (
    analyze_completeness,
    case_states,
    diff_models,
    empty_policy,
    expected_graph_keys,
    expected_table_keys,
    format_diff,
    format_text_model_table,
    load_text_model_dir,
    model_options,
    parse_graph_file,
    parse_text_model_file,
    render_graph_spec,
    route_keys_by_case,
    validate_config,
    verify_generated_files,
    write_generated_files,
)
from ai_autotest_framework.data import GENERATORS


def _write(tmp_path: Path, files: dict[str, str]) -> Path:
    tmp_path.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (tmp_path / name).write_text(content, encoding="utf-8")
    return tmp_path


def _table(table_id: str, node: str, kind: str, role: str, req: str, extra: str = "") -> str:
    return (
        f"# table: {table_id}\n"
        f"title: {table_id}\n"
        f"node: {node}\n"
        f"kind: {kind}\n"
        f"{extra}role: {role}\n"
        "\n"
        f"## tc1: {table_id} [{req}]\n"
        f"- open the {node} screen\n"
        f"  => the {node} screen is visible [{req}]\n"
    )


BASE_GRAPH = """# graph: shop
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog

## node: product
title: Product
url: /products/:id

## node: cart
title: Cart
url: /cart
menu: Cart

## node: checkout
title: Checkout
url: /checkout
allow-single-kind: true

## edge: cart-to-checkout
from: cart
to: checkout
- proceed to checkout
"""


def _base_files() -> dict[str, str]:
    return {
        "shop.graph.md": BASE_GRAPH,
        "home.landing.model.md": _table("home.landing", "home", "positive", "customer", "SHOP-HOME-01"),
        "catalog.list.model.md": _table("catalog.list", "catalog", "positive", "customer", "SHOP-CATALOG-01"),
        "catalog.list.neg.model.md": _table("catalog.list.neg", "catalog", "negative", "customer", "SHOP-CATALOG-02"),
        "product.view.model.md": _table(
            "product.view", "product", "positive", "customer", "SHOP-PRODUCT-01", "route: catalog\n"
        ),
        "product.view.neg.model.md": _table(
            "product.view.neg", "product", "negative", "customer", "SHOP-PRODUCT-02", "route: catalog\n"
        ),
        "cart.list.model.md": _table("cart.list", "cart", "positive", "customer", "SHOP-CART-01"),
        "cart.list.neg.model.md": _table("cart.list.neg", "cart", "negative", "customer", "SHOP-CART-02"),
        "checkout.pay.model.md": _table("checkout.pay", "checkout", "positive", "customer", "SHOP-CHECKOUT-01"),
    }


def _config(tmp_path: Path, loaded: dict, roles=None) -> dict:
    return {
        "projectName": "test",
        "paths": {
            "root": str(tmp_path),
            "e2eDir": str(tmp_path),
            "requirementsDir": str(tmp_path),
            "requirementsIndex": str(tmp_path / "index.md"),
            "specsDir": str(tmp_path / "specs"),
            "pagesDir": str(tmp_path / "pages"),
            "testIdScanDirs": [],
        },
        "roles": roles or [{"sheet": "Customer", "reqRole": "customer", "fixture": "customer"}],
        "runtime": {
            "openImport": {"from": "e2e.page", "fn": "open"},
            "stepImport": "ai_autotest_framework.runtime",
            "dataImport": "ai_autotest_framework.runtime",
            "pageImport": "ai_autotest_framework.runtime",
            "baseFixtures": ["page"],
            "pagesImport": "pages",
        },
        "modelSource": {"kind": "text", "load": lambda **kwargs: loaded},
        "app": {"extractRoutes": lambda: [], "extractTestIds": lambda: {}},
    }


def test_graph_policy_defaults_and_options(tmp_path: Path) -> None:
    loaded = load_text_model_dir(str(_write(tmp_path / "default", _base_files())))
    assert loaded["problems"] == []
    menu = next(edge for edge in loaded["model"]["graph"]["edges"] if edge["id"] == "menu-home-catalog")
    assert menu["steps"][0]["id"] == "open-menu-catalog"
    assert menu["steps"][0]["text"] == "открыть в главном меню раздел Catalog"

    templated = load_text_model_dir(
        str(_write(tmp_path / "template", _base_files())),
        options={"graph": {"menuStep": {"text": "open {label} ({node})", "id": "nav-{node}"}}},
    )
    assert templated["problems"] == []
    edge = next(item for item in templated["model"]["graph"]["edges"] if item["id"] == "menu-home-catalog")
    assert edge["steps"][0]["id"] == "nav-catalog"
    assert edge["steps"][0]["text"] == "open Catalog (catalog)"

    start_files = _base_files()
    start_files["shop.graph.md"] = BASE_GRAPH.replace("allow-start-tables: true\n", "")
    start_dir = _write(tmp_path / "start", start_files)
    strict_start = load_text_model_dir(str(start_dir))
    assert any("must have no decision tables" in item for item in strict_start["problems"])
    allowed_start = load_text_model_dir(str(start_dir), options={"graph": {"allowStartTables": True}})
    assert allowed_start["problems"] == []

    kind_files = _base_files()
    kind_files.pop("catalog.list.neg.model.md")
    kind_dir = _write(tmp_path / "kind", kind_files)
    strict_kind = load_text_model_dir(str(kind_dir))
    assert any("must have at least one positive and one negative" in item for item in strict_kind["problems"])
    relaxed_kind = load_text_model_dir(str(kind_dir), options={"graph": {"requireKindPairs": False}})
    assert relaxed_kind["problems"] == []


def test_graph_policy_max_links(tmp_path: Path) -> None:
    graph = """# graph: chain
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: a
title: A
url: /a
menu: A
allow-single-kind: true

## node: b
title: B
url: /b
menu: B
allow-single-kind: true

## node: c
title: C
url: /c
menu: C
allow-single-kind: true
"""

    def chain_table(table_id: str, node: str, link: str) -> str:
        return (
            f"# table: {table_id}\n"
            f"title: {table_id}\n"
            f"node: {node}\n"
            "kind: positive\n"
            "role: customer\n\n"
            f"## tc1: {table_id} [CHAIN-{node.upper()}-01]\n"
            f"- open {node}\n"
            f"  => {node} is visible\n"
            f"{link}"
        )

    files = {
        "chain.graph.md": graph,
        "home.landing.model.md": chain_table("home.landing", "home", ""),
        "a.list.model.md": chain_table("a.list", "a", "-> link: b | b.list.tc1\n"),
        "b.list.model.md": chain_table("b.list", "b", "-> link: c | c.list.tc1\n"),
        "c.list.model.md": chain_table("c.list", "c", ""),
    }
    directory = _write(tmp_path, files)
    full = load_text_model_dir(str(directory))
    assert full["problems"] == []
    assert any(
        item["caseIds"] == ["a.list.tc1", "b.list.tc1", "c.list.tc1"] for item in full["model"]["executions"]
    )
    short = load_text_model_dir(str(directory), options={"graph": {"maxLinks": 1}})
    assert any('exceeds 1 redirects at node "c"' in item for item in short["problems"])


def test_edge_expectations_parsed_gated_and_rendered(tmp_path: Path) -> None:
    files = _base_files()
    files["shop.graph.md"] = BASE_GRAPH + "  => checkout page is visible\n"
    directory = _write(tmp_path, files)
    loaded = load_text_model_dir(str(directory))
    assert loaded["problems"] == []
    model = loaded["model"]
    graph = model["graph"]
    edge = next(item for item in graph["edges"] if item["id"] == "cart-to-checkout")
    assert edge["steps"][0]["expects"][0]["id"] == "checkout-page-is-visible"
    assert list(expected_graph_keys(graph)["checks"]) == ["checkout-page-is-visible"]
    assert "checkout-page-is-visible" in route_keys_by_case(model)["checkout.pay.tc1"]["checks"]

    config = _config(directory, loaded)
    write_generated_files(model, config)
    spec = (directory / "specs" / "test_cart_list.py").read_text(encoding="utf-8")
    assert "from pages.shop_graph import actions as graph_actions, checks as graph_checks" in spec
    assert "checks = {**graph_checks, **table_checks_0}" in spec
    stub_path = directory / "pages" / "shop_graph.py"
    stub = stub_path.read_text(encoding="utf-8")
    assert '@check("checkout-page-is-visible")' in stub

    without_check = "\n".join(line for line in stub.split("\n") if "checkout-page-is-visible" not in line)
    stub_path.write_text(without_check, encoding="utf-8")
    drift = verify_generated_files(model, config)
    assert 'shop_graph.py: missing check("checkout-page-is-visible")' in drift

    orphan = parse_graph_file(
        "# graph: g\nstart: a\n\n## node: a\nurl: /\nstart: true\n\n## node: b\nurl: /b\n\n"
        "## edge: a-b\nfrom: a\nto: b\n  => lonely\n",
        "g.graph.md",
    )
    assert any('expectation "=>" without a preceding "-" step' in item for item in orphan["problems"])


def test_custom_generators_in_edge_steps(tmp_path: Path) -> None:
    files = _base_files()
    files["shop.graph.md"] = BASE_GRAPH.replace(
        "- proceed to checkout\n",
        '- proceed to checkout | Data.custom()\n  => checkout page is visible | Data.custom()\n',
    )
    directory = _write(tmp_path, files)
    without = load_text_model_dir(str(directory))
    assert any("unknown data generator Data.custom" in item for item in without["problems"])
    with_custom = load_text_model_dir(str(directory), generators=set(GENERATORS) | {"custom"})
    assert with_custom["problems"] == []


def test_case_level_role_tags_path_roundtrip() -> None:
    legacy = """# table: legacy.screen
title: Legacy
role: guest
path: /a -> /b

## tc1: Default path [APP-UI-01]
- open the screen
  => the screen is visible

## tc2: Override [APP-UI-02]
role: guest, customer
tags: slow, smoke
path: /a -> /c
- open the screen
  => the screen is visible
"""
    parsed = parse_text_model_file(legacy, "legacy.screen.model.md")
    assert parsed["problems"] == []
    tc1, tc2 = parsed["cases"]
    assert tc1["roles"] == ["guest"]
    assert tc2["roles"] == ["guest", "customer"]
    assert tc2["tags"] == ["slow", "smoke"]
    assert tc2["states"] == [{"title": "/a", "url": "/a"}, {"title": "/c", "url": "/c"}]
    assert tc2["path"] == ["/a", "/c"]
    assert "states" not in tc1

    text = format_text_model_table(parsed["table"], parsed["cases"])
    assert "role: guest, customer\n" in text
    assert "path: /a -> /c\n" in text
    reparsed = parse_text_model_file(text, "legacy.screen.model.md")
    assert reparsed["problems"] == []
    again = next(item for item in reparsed["cases"] if item["num"] == 2)
    assert again["roles"] == ["guest", "customer"]
    assert again["states"] == [{"title": "/a", "url": "/a"}, {"title": "/c", "url": "/c"}]
    assert again["tags"] == tc2["tags"]

    broken = parse_text_model_file(
        "# table: t\nrole: guest\n\n## tc1: X [APP-UI-03]\nrole:\n- step\n  => done\n", "t.model.md"
    )
    assert any("case role is empty" in item for item in broken["problems"])


def test_role_matrix_multi_role_case(tmp_path: Path) -> None:
    files = {
        "shop.graph.md": """# graph: shop
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog
allow-single-kind: true
""",
        "home.landing.model.md": _table("home.landing", "home", "positive", "guest", "SHOP-HOME-01"),
        "catalog.search.model.md": """# table: catalog.search
title: Search by name
node: catalog
kind: positive
role: guest, customer

## tc1: Search by name [SHOP-SEARCH-01]
- fill the search field
  => the product list is shown
""",
    }
    directory = _write(tmp_path, files)
    loaded = load_text_model_dir(str(directory))
    assert loaded["problems"] == []
    model = loaded["model"]
    executions = [item for item in model["executions"] if item["sourceCase"] == "catalog.search.tc1"]
    assert [item["role"] for item in executions] == ["guest", "customer"]
    assert [item["id"] for item in executions] == [
        "catalog.search.tc1 [guest]",
        "catalog.search.tc1 [customer]",
    ]
    assert [item["name"] for item in executions] == [
        "test_catalog_search_tc1_search_by_name_for_guest",
        "test_catalog_search_tc1_search_by_name_for_customer",
    ]
    config = _config(
        directory,
        loaded,
        roles=[
            {"sheet": "Guest", "reqRole": "guest", "fixture": "guest"},
            {"sheet": "Customer", "reqRole": "customer", "fixture": "customer"},
        ],
    )
    table = next(item for item in model["tables"] if item["id"] == "catalog.search")
    spec = render_graph_spec(
        table, [item for item in model["executions"] if item["table"] == table["id"]], model["graph"], model["tc"], config
    )
    assert "def test_catalog_search_tc1_search_by_name_for_guest(page, guest, customer):" in spec
    assert "def test_catalog_search_tc1_search_by_name_for_customer(page, guest, customer):" in spec
    assert "'tc', \"catalog.search.tc1 [guest]\"" in spec
    assert "'tc', \"catalog.search.tc1 [customer]\"" in spec


def test_role_matrix_chain_segment_page(tmp_path: Path) -> None:
    files = {
        "shop.graph.md": """# graph: shop
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog
allow-single-kind: true

## node: order
title: Order
url: /order
allow-single-kind: true
""",
        "home.landing.model.md": _table("home.landing", "home", "positive", "guest", "SHOP-HOME-01"),
        "catalog.search.model.md": """# table: catalog.search
title: Catalog search
node: catalog
kind: positive
role: student

## tc1: Search [SHOP-SEARCH-01]
- fill the search field
  => the product list is shown
-> link: order | order.view.tc1
""",
        "order.view.model.md": """# table: order.view
title: Order
node: order
kind: positive
route: catalog
role: guest

## tc1: Open the order [SHOP-ORDER-01]
- open the first order
  => the order is visible
""",
    }
    directory = _write(tmp_path, files)
    loaded = load_text_model_dir(str(directory))
    assert loaded["problems"] == []
    model = loaded["model"]
    config = _config(
        directory,
        loaded,
        roles=[
            {"sheet": "Guest", "reqRole": "guest", "fixture": "guest", "pageFixture": "guest_page"},
            {"sheet": "Student", "reqRole": "student", "fixture": "student", "pageFixture": "student_page"},
        ],
    )
    table = next(item for item in model["tables"] if item["id"] == "catalog.search")
    spec = render_graph_spec(
        table, [item for item in model["executions"] if item["table"] == table["id"]], model["graph"], model["tc"], config
    )
    assert "guest_page" in spec and "student_page" in spec
    assert "'page': guest_page," in spec
    assert "run_chain(data, page=student_page" in spec


def _implemented_pages(model: dict) -> dict:
    pages: dict[str, dict] = {}
    for table in model["tables"]:
        cases = [item for item in model["tc"] if item["table"] == table["id"]]
        keys = expected_table_keys(cases)
        pages[table["id"]] = {
            "actions": {key: {"status": "implemented", "assertions": 0, "body": ""} for key in keys["actions"]},
            "checks": {key: {"status": "implemented", "assertions": 1, "body": ""} for key in keys["checks"]},
            "testIds": set(),
        }
    graph_keys = expected_graph_keys(model["graph"])
    pages["shop_graph"] = {
        "actions": {key: {"status": "implemented", "assertions": 0, "body": ""} for key in graph_keys["actions"]},
        "checks": {key: {"status": "implemented", "assertions": 1, "body": ""} for key in graph_keys["checks"]},
        "testIds": set(),
    }
    return pages


def test_case_states_and_completeness(tmp_path: Path) -> None:
    loaded = load_text_model_dir(str(_write(tmp_path / "base", _base_files())))
    model = loaded["model"]
    assert [item["url"] for item in case_states(model, "product.view.tc1")] == [
        "/",
        "/catalog",
        "/products/:id",
    ]
    assert [item["url"] for item in case_states(model, "checkout.pay.tc1")] == ["/", "/cart", "/checkout"]
    legacy = load_text_model_dir(
        str(
            _write(
                tmp_path / "legacy",
                {
                    "legacy.model.md": "# table: legacy\nrole: guest\npath: /a -> /b\n\n"
                    "## tc1: Legacy [APP-UI-01]\n- open the screen\n  => the screen is visible\n"
                },
            )
        )
    )["model"]
    assert [item["url"] for item in case_states(legacy, "legacy.tc1")] == ["/a", "/b"]

    def requirement(code: str, text: str, screen: str) -> dict:
        return {
            "code": code,
            "epic": "SHOP",
            "feature": code.split("-")[1],
            "epicName": "Shop",
            "featureName": code.split("-")[1],
            "text": text,
            "role": "customer",
            "screen": screen,
            "kind": "UI",
            "file": "shop.md",
        }

    report = analyze_completeness(
        requirements={
            "SHOP-HOME-01": requirement("SHOP-HOME-01", "A customer opens the home page.", "/"),
            "SHOP-PRODUCT-01": requirement("SHOP-PRODUCT-01", "A customer opens a product page.", "/products/:id"),
            "SHOP-CHECKOUT-01": requirement("SHOP-CHECKOUT-01", "A customer pays for the order.", "/checkout"),
        },
        model=model,
        pages=_implemented_pages(model),
        deferred=set(),
        unit_refs={},
        app_routes=["/", "/catalog", "/products/:param", "/cart", "/checkout"],
        app_test_ids={},
        used_test_ids=set(),
        test_id_policy=empty_policy(),
    )
    row = next(item for item in report["rows"] if item["code"] == "SHOP-PRODUCT-01")
    assert row["screenCovered"] is True
    assert report["summary"]["screenMismatches"] == 0
    assert report["summary"]["dynamicScreens"] == 1
    assert report["summary"]["routesWithoutModel"] == []


def test_diff_models_reports_graph_changes(tmp_path: Path) -> None:
    before = load_text_model_dir(str(_write(tmp_path / "before", _base_files())))["model"]
    changed_files = _base_files()
    changed_files["shop.graph.md"] = BASE_GRAPH.replace("menu: Catalog", "menu: Catalogue").replace(
        "- proceed to checkout\n", "- proceed to checkout\n  => checkout page is visible\n"
    )
    after = load_text_model_dir(str(_write(tmp_path / "after", changed_files)))["model"]
    diff = diff_models(before, after)
    assert any(
        item["graph"] == "shop" and item["id"] == "catalog" and "menu" in item["changes"]
        for item in diff["graphs"]["nodes"]["changed"]
    )
    assert any(
        item["id"] == "cart-to-checkout" and "steps" in item["changes"]
        for item in diff["graphs"]["edges"]["changed"]
    )
    text = format_diff(diff)
    assert "~ node shop/catalog: menu" in text
    assert "~ edge shop/cart-to-checkout: steps" in text

    chained_files = _base_files()
    chained_files["cart.list.model.md"] = (
        _base_files()["cart.list.model.md"] + "-> link: checkout | checkout.pay.tc1\n"
    )
    chained = load_text_model_dir(str(_write(tmp_path / "chained", chained_files)))["model"]
    diff2 = diff_models(before, chained)
    assert "cart.list.tc1 → checkout.pay.tc1" in diff2["executions"]["added"]
    assert "+ execution cart.list.tc1 → checkout.pay.tc1" in format_diff(diff2)


def _minimal_config() -> dict:
    return {
        "projectName": "test",
        "paths": {
            "root": ".",
            "e2eDir": "e2e",
            "requirementsDir": "docs/requirements",
            "requirementsIndex": "docs/requirements/index.md",
            "specsDir": "e2e/specs",
            "pagesDir": "e2e/pages",
            "testIdScanDirs": [],
        },
        "roles": [{"sheet": "Customer", "reqRole": "customer", "fixture": "customer"}],
    }


def test_config_validation_graph_and_lint() -> None:
    def config(extra: dict) -> dict:
        result = copy.deepcopy(_minimal_config())
        result.update(extra)
        return result

    with pytest.raises(ValueError, match="label"):
        validate_config(config({"graph": {"menuStep": {"text": "open menu", "id": "menu-{node}"}}}))
    with pytest.raises(ValueError, match="node"):
        validate_config(config({"graph": {"menuStep": {"text": "open {label}", "id": "menu"}}}))
    with pytest.raises(ValueError, match="maxLinks"):
        validate_config(config({"graph": {"maxLinks": -1}}))
    with pytest.raises(ValueError, match="requireKindPairs"):
        validate_config(config({"graph": {"requireKindPairs": "yes"}}))
    with pytest.raises(ValueError, match="ruleset"):
        validate_config(config({"utr": {"lint": {"ruleset": "other"}}}))
    with pytest.raises(ValueError, match="severity"):
        validate_config(config({"utr": {"lint": {"rules": [{"id": "X", "severity": "fatal", "pattern": "a"}]}}}))
    validate_config(
        config(
            {
                "graph": {
                    "menuStep": {"text": "open {label}", "id": "menu-{node}"},
                    "maxLinks": 0,
                    "requireKindPairs": False,
                    "allowStartTables": True,
                },
                "utr": {"lint": {"ruleset": "ru-utr", "rules": [{"id": "X-01", "severity": "warning", "pattern": "слово"}]}},
            }
        )
    )
    assert model_options(config({"graph": {"maxLinks": 1}})) == {"graph": {"maxLinks": 1}}
    assert model_options(_minimal_config()) is None
