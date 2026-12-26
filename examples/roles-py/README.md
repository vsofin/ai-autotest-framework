# roles-py: та же модель на Python

Пример показывает паритет двух реализаций: файлы модели (`*.graph.md`,
`*.model.md`) и требования — те же, что в [roles-ts](../roles-ts), но генератор
пишет pytest-спеки, а Page Objects анализирует `ast`.

## Что совпадает

| | roles-ts | roles-py |
| --- | --- | --- |
| Таблицы / кейсы | 10 / 10 | 10 / 10 |
| `atf check` | active UI 10, fully automated 10, obligations 4/4 | то же |
| `atf completeness` | маршруты 6/6, `data-testid` 22/22 | то же |
| `atf traceability` | 10 требований, 72 связи, 0 gaps | то же |

Отличается только сгенерированный код: `test_orders_list.py` вызывает
`run_chain(..., subtests=subtests)` — каждое звено цепочки выполняется в своём
subtest, и упавшее звено не скрывает следующее. Ролевая матрица работает так же:
`test_search_query.py` содержит два теста — `..._for_guest` и `..._for_customer`.

## Запуск

    python -m ai_autotest_framework parse --config examples/roles-py/atf.config.py
    python -m ai_autotest_framework verify --config examples/roles-py/atf.config.py
    python -m ai_autotest_framework check --config examples/roles-py/atf.config.py
    python -m ai_autotest_framework utr-lint --config examples/roles-py/atf.config.py

Без установки пакета нужен `PYTHONPATH=python/src`. Для запуска самих тестов
нужны `pytest`, `pytest-playwright`, `allure-pytest`, `pytest-subtests`
(extra `runtime`) и браузеры Playwright.

`src/templates/*.html` — мини-приложение: `extract_test_ids_from_dirs` читает
адреса `data-testid` из шаблонов.
