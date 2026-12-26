# graph-ts: один граф состояний

Пример полного статического конвейера на TypeScript: экранный граф, таблицы
решений, сгенерированные спеки и Page Objects, все гейты зелёные.

## Модель

    home (/) ──меню──▶ catalog (/catalog) ──шаг таблицы──▶ product (/products/:id)
      │                    │
      └──меню──▶ cart (/cart) ──ребро──▶ checkout (/checkout)

| Таблица | Узел | Вид | Что показывает |
| --- | --- | --- | --- |
| `home.landing` | home | positive | таблица на стартовом узле: `allow-start-tables`, `allow-single-kind` |
| `catalog.search` | catalog | positive | обычный кейс с данными |
| `catalog.search.neg` | catalog | negative | запрет и граница из требований (`Data.text(41)`) |
| `product.view` | product | positive | динамический экран: `route: catalog` у таблицы и `route: cart` у кейса; ожидания привязаны к своим требованиям |
| `product.view.neg` | product | negative | ошибка для неизвестного товара |
| `cart.view` | cart | positive | `-> link: checkout` — цепочка до оплаты |
| `cart.view.neg` | cart | negative | запрет оформления пустой корзины |
| `checkout.pay` | checkout | positive | единственная таблица узла: `allow-single-kind`; `Data.env(...)` |

Узел `product` динамический: маршрут графа доходит до статического
предшественника (`catalog` или `cart`), а конкретный товар открывает шаг
таблицы. Поэтому в `execution.states` кейса `product.view.tc1` попадают
`Home → Catalog → Product`, а в спеке первым шагом идёт `open-menu-catalog`.

Ребро `cart-to-checkout` несёт ожидание (`=> the checkout summary is visible`):
переход проверяется в графовом Page Object `shop_graph.ts` наравне с шагами
таблиц. Шаблон шага меню задан в `atf.config.mjs` (`graph.menuStep`).

Кейс `cart.view.tc1` связан с оплатой: вместо двух отдельных тестов генератор
собирает один сценарий `cart.view.tc1 → checkout.pay.tc1` на `runChain`.

## Что проверяют гейты

- `atf parse` — 8 таблиц, 10 кейсов, 11 требований покрыты, проблем нет.
- `atf verify` — спеки и Page Objects совпадают с моделью.
- `atf check` — `active UI 11, fully automated 11, weak checks 0, overloaded cases 0, obligations 6/6, redundant cases 0, gaps 0`.
- `atf utr-lint` — требования написаны без находок в строгом режиме.
- `atf optimal` — 10 кейсов, 28 элементов покрытия, все essential.
- `atf completeness` — Level 1: 11/11, расхождений экранов 0; Level 2: 6/6; Level 3: маршруты 5/5, `data-testid` 21/22 (один в allowlist).

Обязательства (Level 2) берутся из текста требований:

| Требование | Обязательство | Чем доказано |
| --- | --- | --- |
| `SHOP-CATALOG-02` | negative: `does not show` | `catalog.search.neg.tc1` |
| `SHOP-CATALOG-03` | boundary: `from 2 to 40` | `catalog.search.neg.tc2`, данные `Data.text(41)` |
| `SHOP-PRODUCT-02` | negative: `shows an error` | `product.view.neg.tc1` |
| `SHOP-CART-02` | negative + branches (`when`) | `cart.view.neg.tc1` |
| `SHOP-CHECKOUT-01` | branches (`if`) | `checkout.pay.tc1` |

Требование `SHOP-PRICE-01` не про UI (`Check: reference`): его закрывает
unit-тест `tests/pricing.test.ts` с пометкой `// req: SHOP-PRICE-01`.

`e2e/model/testid-allowlist.json` показывает осознанное исключение гейта
`data-testid`, `e2e/model/quality.baseline.json` — ratchet: 11 автоматизированных
требований, 0 непокрытых обязательств, 0 избыточных кейсов.

## Запуск

    npm run build
    node --import tsx typescript/src/cli.ts parse --no-write --config examples/graph-ts/atf.config.mjs
    node --import tsx typescript/src/cli.ts verify --config examples/graph-ts/atf.config.mjs
    node --import tsx typescript/src/cli.ts check --config examples/graph-ts/atf.config.mjs
    node --import tsx typescript/src/cli.ts utr-lint --config examples/graph-ts/atf.config.mjs

`src/app/**` — мини-приложение из вёрстки: `extractFileRouterRoutes` читает
маршруты файлового роутера, `extractTsTestIds` — адреса `data-testid`. Никаких
регулярных выражений в конфиге: адаптеры входят в пакет.

## Заметки

- Динамический экран `/products/:id` закрывает требование по родителю `/products`:
  `atf completeness` показывает `Requirement screen mismatches: 0 (dynamic: 4)`.
- Шаблон шага меню (`graph.menuStep`) и линтер требований (`utr.lint`) настраиваются
  в `atf.config.mjs`; здесь действуют значения по умолчанию для `utr-lint` (`ste100`).
