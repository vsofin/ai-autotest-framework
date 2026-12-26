from pathlib import Path

from ai_autotest_framework import define_config, extract_test_ids_from_dirs

# Тот же контракт, что у examples/roles-ts, но на Python: те же файлы модели
# (*.graph.md + *.model.md), те же требования, свой генератор pytest-спеков
# и свой анализатор Page Objects (ast).
#
# Запуск из корня репозитория:
#   python -m ai_autotest_framework check --config examples/roles-py/atf.config.py
BASE = Path(__file__).resolve().parent

config = define_config(
    projectName="example-roles-py",
    language="python",
    paths={
        "root": ".",
        "e2eDir": "e2e",
        "requirementsDir": "docs/requirements",
        "requirementsIndex": "docs/requirements/index.md",
        "specsDir": "e2e/specs",
        "pagesDir": "e2e/pages",
        "testIdScanDirs": ["e2e/pages"],
    },
    roles=[
        {"sheet": "Guest", "reqRole": "guest", "fixture": "guest"},
        {"sheet": "Customer", "reqRole": "customer", "fixture": "customer"},
        {"sheet": "Admin", "reqRole": "admin", "fixture": "admin"},
    ],
    graph={
        "menuStep": {
            "text": "open the {label} section in the main menu",
            "id": "open-menu-{node}",
        }
    },
    runtime={
        "openImport": {"from": "e2e.page", "fn": "open"},
        "stepImport": "ai_autotest_framework.runtime",
        "dataImport": "ai_autotest_framework.runtime",
        "pageImport": "ai_autotest_framework.runtime",
        "pagesImport": "e2e.pages",
        "pageFixture": "page",
        "baseFixtures": ["page"],
    },
    app={
        # В реальном проекте список маршрутов берётся из URL-конфига
        # (Django urls.py, Flask routes); здесь он задан явно.
        "extractRoutes": lambda: ["/", "/signin", "/search", "/orders", "/orders/:id", "/admin/users"],
        "extractTestIds": lambda: extract_test_ids_from_dirs([str(BASE / "src")], str(BASE)),
    },
)
