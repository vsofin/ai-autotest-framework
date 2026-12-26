# roles-ts: ролевые графы

Три роли магазина — гость, покупатель, администратор — описаны тремя
независимыми графами. У каждой роли свой стартовый экран, свои маршруты и свой
Page Object переходов.

## Модель

| Граф | Роль | Узлы | Таблицы |
| --- | --- | --- | --- |
| `guest` | guest | home (старт), signin, search | `home.landing`, `signin.form`, `signin.form.neg`, `search.query` |
| `customer` | customer | orders (старт), order | `orders.list`, `orders.list.neg`, `order.view`, `order.view.neg` |
| `admin` | admin | users (старт) | `users.list`, `users.list.neg` |

Что показывает пример:

- **Независимость ролей.** Маршруты, меню и Page Object переходов не пересекаются: `guest_graph.ts`, `customer_graph.ts`, `admin_graph.ts`.
- **Явный `graph:`.** Таблица `search.query` многоролевая (`role: guest, customer`) и подходит сразу двум графам, поэтому граф задан явно. Уберите строку `graph: guest` — `atf parse` попросит её вернуть (сценарий `ambiguous-graph` в `gates-ts`).
- **Цепочка внутри роли.** `orders.list.tc1` продолжается на карточке заказа (`-> link: order | order.view.tc1`); ссылка на узел чужого графа отклоняется (сценарий `cross-graph-link`).
- **Динамический экран.** `order.view` и `order.view.neg` привязаны к узлу `order` (`/orders/:id`) с `route: orders`.
- **Модель как данные.** `inspect.mjs` печатает `model.graphs`, вычисленный `table.graph`, явный `graphDeclared`, `graphPageForCase` и роль каждого исполнения.
- **Ролевая матрица.** Многоролевая таблица `search.query` (`role: guest, customer`) даёт два теста — под фикстуру `guest` и под фикстуру `customer`; в именах тестов и метке `tc` роль указана в квадратных скобках.

## Многоролевая таблица: как выполняется

Для каждой роли из шапки таблицы генератор создаёт отдельное исполнение
(`execution.role`). Роли в шапке таблицы означают, для кого кейс применим, а
фикстура выбирается по роли: для `search.query` это тесты
`search.query.tc1 [guest]` и `search.query.tc1 [customer]`. Если цепочка
переходит на сегмент другой роли, сегмент получает `page` своей роли
(`runChain` подставляет его в контекст сегмента).

## Запуск

    npm run build
    node --import tsx typescript/src/cli.ts check --config examples/roles-ts/atf.config.mjs
    node examples/roles-ts/inspect.mjs

`atf check` выводит `active UI 10, fully automated 10, weak checks 0, overloaded cases 0, obligations 4/4, redundant cases 0, gaps 0`.
