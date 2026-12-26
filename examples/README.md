# Примеры

Примеры показывают, как растёт модель одного и того же продукта (магазин) и что
даёт каждый уровень: от одной таблицы до ролевых графов и гейтов.

| Пример | Что показывает | Стек |
| --- | --- | --- |
| [basic-ts](basic-ts) | Минимальная таблица в старом формате `path:`: `parse`, `generate`, `verify`, `check`, `utr-lint`. | TypeScript |
| [basic-py](basic-py) | То же на Python: pytest + Playwright + Allure. | Python |
| [graph-ts](graph-ts) | Один общий граф состояний: узлы и меню, пары positive/negative, динамический экран через `route:`, цепочка `-> link:`, обязательства из требований, гейт `data-testid`, ratchet-базовая линия. | TypeScript |
| [roles-ts](roles-ts) | Ролевые графы (guest, customer, admin): независимые маршруты, явный `graph:`, `graphPageForCase`, модель как данные (`inspect.mjs`). | TypeScript |
| [roles-py](roles-py) | Та же модель, что в `roles-ts`, на Python: те же файлы `*.graph.md` и `*.model.md`, свой генератор и анализатор Page Objects. | Python |
| [gates-ts](gates-ts) | Демо «шорткат ИИ-агента → вердикт гейта»: 17 сценариев, каждый ловится своим гейтом. | TypeScript |

## Как запускать

Примеры — фикстуры статического конвейера: в репозитории фреймворка нет
Playwright, поэтому спеки не выполняются, а проверяются гейтами. Конфигурации
импортируют пакет по имени, поэтому нужен собранный `dist`:

    npm run build

Дальше — из корня репозитория:

    node --import tsx typescript/src/cli.ts check --config examples/graph-ts/atf.config.mjs
    node --import tsx typescript/src/cli.ts check --config examples/roles-ts/atf.config.mjs
    node examples/roles-ts/inspect.mjs
    node examples/gates-ts/demo.mjs
    python -m ai_autotest_framework check --config examples/roles-py/atf.config.py

В проекте-потребителе те же команды выглядят как `npx atf check`.

Команды `coverage`, `optimal`, `completeness`, `traceability` и `manifest` читают
`e2e/model/model.json`, поэтому сначала нужен `atf parse`. Производные файлы
(`model.json`, `traceability.json`, `requirements.json`, отчёты) в примерах не
хранятся: они перечислены в `.gitignore`.

Все примеры проверяются в `npm test` (`typescript/tests/examples.test.ts`) и
`python -m pytest` (`python/tests/test_examples.py`): сломанный пример — это
сломанный тест.

## Что смотреть в первую очередь

1. `graph-ts/e2e/model/tables/shop.graph.md` — экранный граф: узлы, меню, явное ребро.
2. `graph-ts/e2e/model/tables/product.view.model.md` — `route:` таблицы и `route:` кейса.
3. `graph-ts/e2e/model/tables/cart.view.model.md` — `-> link:` и цепочка `runChain` в сгенерированной спеке.
4. `roles-ts/e2e/model/tables/*.graph.md` — три ролевых графа.
5. `gates-ts/demo.mjs` — что именно ловит каждый гейт.

## Шаблон шага меню

Текст и ключ синтезированного шага меню задаёт политика графа в конфигурации
проекта (`graph.menuStep`). В примерах `graph-ts`, `roles-ts` и `roles-py`
шаблон английский: `open the {label} section in the main menu` /
`open-menu-{node}`. Без настройки действует прежний русский шаблон
`открыть в главном меню раздел {label}`.
