from pathlib import Path

from ai_autotest_framework import define_config, extract_test_ids_from_dirs

BASE = Path(__file__).resolve().parent

config = define_config(
    projectName="example-basic-py",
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
        {"sheet": "User", "reqRole": "user", "fixture": "user"},
    ],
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
        "extractRoutes": lambda: ["/login", "/dashboard"],
        "extractTestIds": lambda: extract_test_ids_from_dirs([str(BASE / "src")], str(BASE)),
    },
)
