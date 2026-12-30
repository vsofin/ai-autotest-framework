# AI Autotest Framework

[English version](README.md)

**Создавайте полные UI E2E-автотесты одним промптом или изменением требований — и получайте детерминированное доказательство, что покрытие действительно полное.**

ИИ-агенты быстро пишут Playwright-тесты, но без детерминированных проверок невозможно быть уверенным, что сгенерированный набор покрывает каждое требование, проверяет негативные и граничные сценарии, содержит настоящие `expect()` вместо пустых заглушек и не оставляет непокрытых экранов в интерфейсе.

**AI Autotest Framework (`atf`)** превращает требования и текстовую тест-модель в замкнутый, машинно-проверяемый контракт:

1. Вы меняете таблицу требований в Markdown (или даёте ИИ-агенту один промпт на добавление фичи и автотестов).
2. Агент создаёт или обновляет компактные тест-кейсы `*.model.md` и реализует методы Page Object.
3. `atf generate`, `atf verify` и `atf check` детерминированно доказывают, что каждое требование, каждая роль, каждое негативное/граничное/ветвящееся обязательство, каждый маршрут и каждый `data-testid` реально покрыты — осмысленными проверками и минимальным набором без дублей.

Если конвейер прошёл — полнота покрытия подтверждена алгоритмами, а не обещанием модели.

Фреймворк не привязан к конкретному проекту и поставляется с двумя реализациями — TypeScript и Python: TypeScript-проекты подключают пути, роли, фикстуры окружения и адаптеры исходного кода через один файл `atf.config.mjs`, а Python-проекты используют `atf.config.py` (см. раздел [«Python-проекты»](#python-проекты)).

## Цикл работы: один промпт или изменение требований

```text
Изменение требований / один промпт ИИ-агенту
        │
        ▼
  docs/requirements/*.md   ──(atf utr-lint)──▶ однозначные, машинно-читаемые требования
        │
        ▼
  e2e/model/tables/*.model.md ──(atf parse)──▶ каноническая модель model.json
        │
        ▼
  atf generate / atf verify ──▶ Playwright *.spec.ts + заготовки Page Object (без расхождений)
        │
        ▼
  atf check                 ──▶ AST-анализ проверок + 3 уровня полноты + Set Cover + testid-гейт
        │
        ▼
  Playwright + Allure       ──(atf results / atf coverage)──▶ подтверждённое покрытие прогона
```

- **Один промпт — замкнутый цикл.** ИИ-агент получает изменение требований, обновляет Markdown-модель, запускает `atf generate`, реализует методы Page Object и итерирует до тех пор, пока `atf check` не вернёт код `0`.
- **Проверки нельзя обойти.** Агент не сможет закрыть покрытие заглушкой `throw new NotImplemented`, пустой функцией, `expect(true).toBe(true)` или формальным `toBeTruthy()` — AST-анализ TypeScript отклонит такие проверки.
- **Невозможно забыть крайние случаи.** Запреты, ограничения и ветвления из текста требований автоматически извлекаются как обязательства, которые должны быть доказаны шагами и ожиданиями кейсов.
- **Нет непокрытого UI.** Обратное покрытие сканирует маршруты приложения и атрибуты `data-testid` в исходниках UI и сообщает обо всём, что не затронуто тестами.
- **Тесты ревьюятся как текст.** Тест-кейс — это несколько строк Markdown в обычном `git diff`.

## Как доказывается полнота покрытия: алгоритмы и библиотеки

Уверенность в 100% покрытии UI E2E достигается детерминированным статическим анализом, графовыми и оптимизационными алгоритмами — без эвристических «оценок на глаз» и без самопроверки LLM.

### Алгоритмы

| Гарантия | Алгоритм / метод | Модуль / команда |
| --- | --- | --- |
| **Однозначность требований** | Детерминированный линтер контролируемого языка на подмножестве **ASD-STE100** (Simplified Technical English) и правилах структуры таблиц **УТР** (`STE-01`–`STE-07`, `UTR-01`–`UTR-03`): длина предложений, точки с запятой, пассивный залог, размытые формулировки, сокращения, фразовые глаголы, номинализации, коды требований и ширина таблиц. | `typescript/src/utr-lint.ts` (`atf utr-lint`) |
| **Корректная детерминированная тест-модель** | Построчный **парсер Markdown DSL** с точной диагностикой `файл:строка`, валидацией генераторов данных, **транслитерацией в латиницу** (`typescript/src/translit.json`), детерминированным построением slug-ключей, суффиксированием коллизий и проверкой конфликтов явных `#id`. | `typescript/src/text-model.ts`, `typescript/src/keys.ts` (`atf parse`) |
| **Отсутствие дрейфа между моделью и спеками** | **Идемпотентный кодогенератор** Playwright `*.spec.ts` и заготовок Page Object (`pages/*.ts`) в паре с точной сверкой текста с нормализацией переводов строк (`sameText`, `diffLine`). | `typescript/src/codegen.ts`, `typescript/src/text.ts` (`atf generate`, `atf verify`) |
| **Реальные проверки вместо заглушек и формальных assert** | **Обход AST TypeScript** (`ts.createSourceFile` + рекурсивный обход узлов) по каждому методу Page Object. Классифицирует методы Page Object как `implemented`, `stub` (`throw new NotImplemented`) или `weak` (нет `expect()`, тривиальные матчеры `toBeTruthy` / `toBeDefined` / `.not.toBeNull()`, тавтологии вроде `expect(true).toBe(true)`). | `typescript/src/page-ast.ts` (`atf check`, `atf completeness`) |
| **Уровень 1 — Контрактная полнота** | **Реляционная сверка множеств** между требованиями, ролями, нормализованными маршрутами (`normalizeRoute`), кейсами модели и статусами Page Object. Проверяет полную (`every`, а не `some`) автоматизацию каждого активного UI-требования, наличие привязанных ожиданий `req:` и трассировку не-UI (`reference`) требований в юнит-тесты (`// req: CODE` или `@req CODE`). | `typescript/src/completeness.ts`, `typescript/src/requirements.ts`, `typescript/src/coverage.ts` |
| **Уровень 2 — Покрытие семантических обязательств** | **Извлечение обязательств из текста требований** по шаблонам в три класса: **негативные** (запреты, отказы, ошибки), **граничные** (пределы, диапазоны, пустые/максимальные значения) и **ветвления** (альтернативы, условия). Сопоставляет каждое обязательство с корпусом шагов, данных и ожиданий связанных кейсов. Не зависит от языка; шаблоны настраиваются через `utr`. | `typescript/src/utr-obligations.ts` (`atf completeness`, `atf check`) |
| **Уровень 3 — Обратное покрытие кода UI** | **AST- и исходное сканирование** маршрутов приложения и атрибутов `data-testid` в исходниках UI (`typescript/src/ts-app.ts`), сверка с использованием `data-testid` в Page Object и тестовых хелперах (`typescript/src/page-ast.ts`). Гейт `testid-allowlist.json` отклоняет новый непокрытый `data-testid` или пояснение в `allowed` короче `MIN_REASON = 8` символов; старый долг учитывается в `legacy`. | `typescript/src/ts-app.ts`, `typescript/src/testid-gate.ts`, `typescript/src/completeness.ts` |
| **Минимальный набор без избыточных кейсов** | **Жадный алгоритм покрытия множества (Greedy Set Cover)** по элементам покрытия (`req:<CODE>`, `role:<CODE>:<role>`, `obl:<CODE>:<kind>`). Делит кейсы на `essential` (единственный кейс, покрывающий элемент), `selected` (добран жадным алгоритмом), `redundant` (полностью перекрыт другими кейсами) и `service` (служебные), а также выявляет пробелы (`gaps`). | `typescript/src/optimal.ts` (`atf optimal`, `atf check`) |
| **Защита от деградации (храповик)** | **Ratchet-baseline** в `quality.baseline.json` фиксирует автоматизированные требования, непокрытые обязательства и избыточные кейсы; ухудшение относительно зафиксированного значения роняет CI, а улучшение подсказывает поднять baseline. | `typescript/src/baseline.ts` (`atf check`, `atf coverage`, `atf completeness`, `atf optimal`) |
| **Сквозная трассируемость и проверка прогона** | **Двунаправленный граф прослеживаемости** (`Требование → Кейс → Шаг → Функция Page Object`) + **разбор результатов Allure (JSON)** для привязки фактических итогов прогона Playwright к кодам требований. | `typescript/src/traceability.ts`, `typescript/src/results.ts`, `typescript/src/manifest.ts`, `typescript/src/coverage.ts` |

### Библиотеки и стек

Ядро фреймворка намеренно минималистично по зависимостям, чтобы проверки были быстрыми, переносимыми и детерминированными:

- **`typescript` (`^5.9.3`) — TypeScript Compiler API** (единственная runtime-зависимость): обеспечивает AST-анализ Page Object, поиск слабых проверок, извлечение `data-testid` из TSX/TS-исходников и сканирование ссылок на требования в коде.
- **Стандартная библиотека Node.js (`>=22.6`)**: `node:fs`, `node:path`, `node:url`, `node:test` — работа с файлами, CLI и модульные тесты без стороннего «шума».
- **Playwright (`@playwright/test`)**: целевой раннер для сгенерированных `*.spec.ts` и Page Object (ставится в проекте-потребителе, ядру фреймворка не требуется).
- **Allure Results (JSON)**: стандартный формат отчётов прогона, который читают `atf results` и `atf coverage`, чтобы доказывать, что требование не только автоматизировано, но и прошло в последнем запуске.
- **Стандарты контролируемого языка (`vendor/`)**: MIT-скиллы **ASD-STE100** (Simplified Technical English) и **Русский УТР** (на принципах ГОСТ Р 58049-2017) для авторов и ИИ-агентов.

## Состояние

Текущий релиз: `0.9.0` (`0.9.x`, до 1.0). Публичный API достаточно стабилен для внешних проектов, но может меняться в минорных версиях. Пакет распространяется через npm и PyPI под именем `ai-autotest-framework`; этот выпуск можно установить с GitHub-тега `v0.9.0`.

## Установка

```bash
npm install --save-dev ai-autotest-framework
npx atf --help
```

Либо напрямую из репозитория по тегу:

```bash
npm install --save-dev "github:vsofin/ai-autotest-framework#v0.9.0"
```

Требования: Node.js 22.6 или новее, TypeScript 5.9 (ставится как зависимость). Сгенерированные TypeScript-спеки импортируют `@playwright/test` и `allure-js-commons`; `@playwright/test` ставится в проекте, а `allure-js-commons` объявлен необязательной peer-зависимостью (`>=3.0.0`):

```bash
npm install --save-dev @playwright/test allure-js-commons
```

## Быстрый старт

```text
my-project/
  atf.config.mjs
  e2e/
    model/tables/auth.login.model.md
    pages/
    specs/
  docs/requirements/
    index.md
    auth.md
```

`e2e/model/tables/auth.login.model.md`:

```markdown
# table: auth.login
title: Login
role: guest
path: Login (/login)

## tc1: Successful login [AUTH-LOGIN-01] @smoke
- open the login page
- fill the email field | "user@example.com"
- fill the password field | "secret"
- click the sign-in button
  => the dashboard is visible [AUTH-LOGIN-01]
```

`atf.config.mjs`:

```js
import { createTextModelSource, defineConfig } from "ai-autotest-framework";

export default defineConfig({
    projectName: "my-project",
    paths: {
        root: ".",
        e2eDir: "e2e",
        requirementsDir: "docs/requirements",
        requirementsIndex: "docs/requirements/index.md",
        specsDir: "e2e/specs",
        pagesDir: "e2e/pages",
        testIdScanDirs: ["src", "app"],
    },
    roles: [
        { sheet: "Guest", reqRole: "guest", fixture: "guest" },
        { sheet: "User", reqRole: "user", fixture: "user" },
    ],
    runtime: {
        fixturesImport: "../fixtures",
        openImport: { from: "../page", fn: "open" },
        stepImport: "../step",
        dataImport: "../data",
        pageImport: "../page",
        baseFixtures: ["page"],
    },
    modelSource: createTextModelSource("e2e/model/tables"),
    app: {
        extractRoutes: () => ["/login", "/dashboard"],
        extractTestIds: () => new Map(),
    },
});
```

Относительные пути в конфигурации разрешаются относительно файла конфигурации.

Дальше:

```bash
npx atf parse        # e2e/model/model.json + сводка (--no-write не записывает файл)
npx atf generate     # спеки и заготовки Page Object
npx atf verify       # падает при расхождении сгенерированных файлов с моделью
npx atf check        # полный статический конвейер полноты
```

В репозитории есть примеры в `examples/`: `basic-ts` и `basic-py` показывают минимальную модель с `path:`, `graph-ts` — граф состояний с ожиданиями рёбер, `route:` и цепочками `-> link:`, `roles-ts` и `roles-py` — ролевые графы, ролевую матрицу и `graphPageForCase` на одной модели в двух стеках, `gates-ts` — как каждый гейт ловит шорткат ИИ-агента. У каждого примера свой README; все они проверяются в `npm test` и `pytest`.

## Формат модели

Один файл — одна таблица (экран или раздел). Имя файла: `<table.id>.model.md`.

| Строка | Значение |
| --- | --- |
| `# table: <id>` | Идентификатор таблицы, строчный с точками (`auth.login`). Обязателен. |
| `title: <text>` | Человеческий заголовок. Необязателен. |
| `role: <role>[, <role>]` | Роли таблицы. Обязательны. |
| `tags: <tag>, ...` | Теги, наследуемые всеми кейсами. Необязательны. |
| `path: /a -> /b` | Цепочка экранов. Формат `Title (/url) -> Title (/url)` тоже допустим. |
| `node: none` / `screens: /a, /b` | Таблица-поток вне графа (многостраничные сценарии через действия Page Object); `screens` объявляет затронутые URL для полноты и обратного покрытия маршрутов. |
| `fixtures: a, b` / `markers: m1, m2` | Дополнительные фикстуры и маркеры рантайма для всех кейсов таблицы (pytest-маркеры в Python; Playwright-теги в TypeScript). Необязательно. |
| `## tc<N>: <title> [REQ-...] @tag` | Кейс. Коды требований и теги необязательны. |
| `route: ...` / `role: ...` / `tags: ...` / `path: ...` / `fixtures: ...` / `markers: ...` / `screens: ...` после `## tcN` | Переопределения кейса: узел маршрута, роли (ролевая матрица), теги, цепочка экранов, дополнительные фикстуры/маркеры/экраны. Необязательны. |
| `- <step text> [#id] [\| "data"]` | Шаг. Явный id стабилизирует имя сгенерированной функции. |
| `  => <text> [REQ-...] [\| "data"]` | Ожидание шага выше. |

Ячейка данных принимает литерал (`"user@example.com"`), число или вызов встроенного генератора (`Data.text()`, `Data.digits()`, `Data.email()`, `Data.int(min, max)`, `Data.oneOf(...)`, `Data.date(minYear, maxYear)`, `Data.env(name, fallback)`, `Data.unique(prefix)`, `Data.caseToken(prefix)` / `Data.case_token(prefix)`). `caseToken` возвращает одно стабильное значение `<prefix>-<hex>` для всех шагов и проверок сгенерированного теста. Хелпер рантайма фреймворка `enter_case` / `enterCase` подставляется автоматически перед данными кейса в каждом сгенерированном тесте, поэтому действия и проверки Page Object получают одно значение, даже если в модели нет `Data.*`-выражений; кастомному провайдеру `dataImport` не нужно реализовывать этот хелпер. У шага может быть несколько ожиданий. В структурированном JSON генераторы и ссылки на состояние можно задавать строками: `| {"Name": "Data.unique('default/e2e')", "Ref": "Data.ref('created')"}`; они вычисляются при запуске теста, а вложенные `{"$state": "key"}` / `{"$ref": "key"}` разрешаются рекурсивно.

После шага можно указать `save: <key>` — возвращаемое действие значение сохраняется в `ctx.state`, а последующие данные используют `Data.ref("<key>")` / `{"$state": "<key>"}`.

Для повторяемых вложенных таблиц runtime предоставляет `NestedTable`, `clickJs`/`click_js`, `pickOption`/`pick_option`, `normText`/`norm_text` и `compactText`/`compact_text` (оба стека): поиск таблицы по заголовкам, добавление/заполнение/удаление строк, safe-клики по overlay, выбор опций combobox/choice-input и нормализация текста заголовков/ячеек.

`atf parse --fix-standalone` проставляет `standalone: false` кейсам-целям ссылок `-> link:` (с явным списком кейсов или всем кейсам целевого узла), которые наследуют standalone-запуск; если правка добавила бы модели новые ошибки, файлы не изменяются.

### Граф состояний и переходов

Начиная с версии 0.3.0 текстовую модель можно описывать как граф состояний.
Файл `*.graph.md` в каталоге модели объявляет узлы (состояния) и явные рёбра
(переходы). Узел привязан к URL-шаблону; таблицы `*.model.md` привязываются к
узлу полями `node:` и `kind: positive|negative`. Для каждого узла с таблицами
требуются как минимум две таблицы: позитивная и негативная, если у узла не
указан флаг `allow-single-kind: true`.

В версии 0.4.0 в одном каталоге можно держать несколько ролевых графов. В шапке
графа поле `role:` задаёт одну роль или список ролей через запятую; роли разных
графов не должны пересекаться, а общий граф без `role:` нельзя сочетать с
ролевыми. Каждый граф валидируется и обходится независимо: URL-шаблоны, рёбра
меню и кратчайшие маршруты не переходят через экраны чужой роли. Таблица с
`node:`/`kind:` попадает в граф по своей `role:`; для таблицы с несколькими
ролями граф выбирается явно полем `graph: <graph.id>` (оно же сохраняется в
`table.graph`). Ссылка `-> link:` не может вести на кейс из другого графа.
В `execution.states` и `execution.path` попадают все узлы пройденных рёбер
маршрута, включая стартовый и промежуточные экраны. Итоговая модель содержит
`model.graphs` для всех графов и `model.graph`, если граф единственный; Page
Object-ы ролевых графов — `<graph.id>_graph.py` / `<graph.id>_graph.ts`.
Поле таблицы `route: <узел>` задаёт статического предшественника, до которого
граф доводит тест, если шаги таблицы сами открывают динамический целевой экран
(`/takt/:id`, `/chat/:id`); кейс может переопределить его строкой
`route: <узел>` после `## tcN`. Флаг узла `allow-start-tables: true` разрешает
таблицы на стартовом экране. `graphPageForCase(model, caseId)` возвращает
графовый Page Object кейса, а `graphDeclared` хранит явное поле `graph:`
отдельно от вычисленного `table.graph`.

```markdown
# graph: vadc
start: root
after-auth: dashboard

## node: root
title: Главная страница
url: /
start: true

## node: dashboard
title: Dashboard
url: /dashboard
menu: Dashboard

## node: health-monitors
title: Health Monitors
url: /health-monitors
menu: Health Monitors

## node: login
title: Login
url: /login
menu-source: false

## edge: login-to-dashboard
from: login
to: dashboard
- войти под учётной записью
```

Правила обхода:

- старт — узел `root`/`start` без таблицы; из него переходы идут кликами по
  главному меню (`menu: <подпись>`), а также по явным рёбрам;
- из любого узла с доступным меню в любой пункт меню ведёт одно ребро-клик;
- для каждой таблицы строится один канонический кратчайший путь от старта;
- ветка таблицы может ссылаться на сценарий другого (или того же) узла
  строкой `-> link: <node> | <table.tcN>, ...`; генерируется отдельный e2e на
  каждый целевой сценарий;
- цепочка ссылок ограничена двумя редиректами; переходы по ссылкам идут по
  кратчайшему пути графа;
- сгенерированный тест начинается с `open()` корневой страницы, затем по
  очереди выполняет шаги рёбер маршрута (клики) и шаги веток; цепочка веток
  выполняется через `runChain` (TypeScript) или `run_chain` с pytest `subtests`
  (Python); Page Object графа (`<graph>_graph.py` / `<graph>_graph.ts`) содержит
  действия-клики по меню;
- `Screen` требования может перечислять несколько экранов через `->` — все
  они должны встретиться на маршруте сценария; legacy-таблицы с `path:`
  продолжают работать рядом с графовыми во время миграции;
- у шага явного ребра (`## edge:`) могут быть ожидания `=>` — как у шага
  таблицы; они становятся проверками графового Page Object и попадают во все
  спеки графа;
- политика сборки графа задаётся секцией `graph` в `atf.config`: шаблоны
  `menuStep: { text, id }` (`{label}`, `{node}`; по умолчанию русский текст и
  ключ `open-menu-{node}`), `requireKindPairs` (по умолчанию `true`),
  `allowStartTables` (`false`), `maxLinks` (`2`); опции приходят в источник
  модели через `ModelSource.load(ctx.options)`;
- ролевая матрица: таблица с несколькими ролями даёт отдельное исполнение на
  каждую роль (`execution.role`, суффикс `[role]` в id теста), а сегмент
  цепочки другой роли получает свой `page` в `runChain`/`run_chain`;
- `caseStates(model, caseId)` возвращает стартовый, промежуточные и конечный
  узлы кейса; им пользуются `atf check` и `atf completeness`; `atf diff`
  показывает изменения узлов, рёбер и исполнений графа; TypeScript- и
  Python-порты пишут одинаковый `model.json`.

### Лёгкая точка входа рантайма (`ai-autotest-framework/runtime`)

Воркеры тестов и лёгкие скрипты могут импортировать рантайм-хелперы из `"ai-autotest-framework/runtime"` без загрузки `typescript` и `node:fs`:

```ts
import { GENERATORS, createData, keyOf } from "ai-autotest-framework/runtime";

export { GENERATORS };
export const Data = createData({ emailDomain: "my-project.test" });
```

Экспортируемые значения: `transliterate`, `slug`, `keyOf`, `Data`, `GENERATORS`, `createData`, `enterCase`, `caseToken`, `normalizeEol`, `sameText`, `diffLine`, `runCase`, `runChain`, `NotImplemented`, `StepSkipped`, `definePage`, `ResourceTracker`, `graphOpenMenu`, `graphOpenPage`, `graphExpectPage`, `trackCleanup`, `waitUntil`; экспортируемые типы: `DataOptions`, `CaseData`, `CaseChainData`, `CaseSegmentData`, `CaseStepData`, `RunCaseContext`, `StepBody`, `PageRegistry`. `definePage()` возвращает реестр actions/checks, который используют сгенерированные заготовки Page Object (паритет с Python `define_page`). Точка входа — **только для Node** (не browser-entry), так как `data.ts` использует `node:crypto` и `process.env`. Приоритет домена почты в `createData`: `options.emailDomain` → `process.env.ATF_EMAIL_DOMAIN` → `"example.test"`, при общем счётчике `serial` на процесс. Текущая область кейса общая для всех экземпляров, созданных через `createData`, и изолирована между конкурентными async-тестами; кастомный модуль `dataImport`, которому нужен `caseToken`, должен быть создан через `createData`. Функции парсера (`resolveKeys`, `isRedundantId`) остаются в корневом экспорте.

Парсер сообщает проблемы с файлом и строкой. `atf parse` завершается с ненулевым кодом при проблемах и не трогает существующий `model.json`, а `atf generate` не работает с битой моделью.

## Команды

| Команда | Что делает |
| --- | --- |
| `atf parse` | Разбирает `*.model.md` в `<e2eDir>/model/model.json` (по умолчанию `e2e/model/model.json`); печатает сводку. |
| `atf generate` | Генерирует Playwright-спеки и заготовки Page Object. |
| `atf verify` | Падает, если сгенерированные файлы отличаются от модели. |
| `atf diff` | Показывает структурную разницу с сохранённым `model.json` (`--text` печатает текущую модель). |
| `atf check` | Полный статический конвейер (модель, дрейф сгенерированных файлов, полнота, обязательства, testid-гейт, минимальный набор). |
| `atf coverage` | Покрытие требований: кейс → автоматизация → последний прогон. |
| `atf completeness` | Трёхуровневый контракт полноты требований. |
| `atf optimal` | Минимальный набор кейсов (set cover) и избыточные кейсы. |
| `atf traceability` | Связи «требование → кейс → шаг → функция Page Object». |
| `atf manifest` | Манифест требований и кейсов для CI и отчётности. |
| `atf results` | Манифест последнего прогона из результатов Allure. |
| `atf utr-lint` | Проверка текста требований по Simplified Technical English. |
| `atf code-lint` | Проверка кода Page Object на фиксированные ожидания и слабые проверки по литералу. |

Глобальная опция `--config=<path>` (или `--config <path>`) выбирает файл конфигурации. Без неё `atf` ищет в рабочем каталоге `atf.config.mjs`, `atf.config.js` или `atf.config.ts` (`atf.config.ts` требует Node 22.18+ или `tsx`). Также доступны `--help`/`-h` и `--version`/`-v`.

### `atf check`

Статический конвейер проверяет:

1. Модель разбирается, и все коды требований существуют.
2. Сгенерированные спеки и заготовки Page Object соответствуют модели (`--no-verify` пропускает эту проверку).
3. У каждого активного UI-требования есть хотя бы один кейс.
4. Каждый кейс автоматизирован и содержит осмысленную проверку (без слабого `expect()`).
5. Заготовки Page Object реализованы.
6. Обязательства из текста требований (негативные, граничные, ветвления) покрыты; существующие пробелы может зафиксировать baseline.
7. Использование `data-testid` соответствует политике проекта (`testid-allowlist.json`).

Сводка также показывает минимальный набор кейсов (избыточные кейсы и пробелы), а ratchet-baseline из `quality.baseline.json` роняет проверку при регрессиях. `--json` печатает результат в JSON в stdout, а сводку — в stderr.

### `atf utr-lint`

Английский аналог русского УТР (упрощённый технический русский). Линтер применяет детерминированное подмножество Simplified Technical English (ASD-STE100) и проверяет структуру таблиц требований:

```bash
npx atf utr-lint                    # строгий режим для docs/requirements
npx atf utr-lint docs/requirements --mode=normal
npx atf utr-lint --json
npx atf utr-lint --warnings-as-errors
```

Правила: длинные предложения, точки с запятой, пассивный залог, размытые слова, сокращения, фразовые глаголы, номинализации, а также проверки таблиц (ширина строки, битые коды, пустые ячейки). Код выхода 1 при ошибках или при любом замечании с `--warnings-as-errors`. Линтер проверяет только форму и никогда не меняет смысл. Таблица правил и настройка шаблонов обязательств для другого языка — в [docs/utr.md](docs/utr.md).

Секция `utr.lint` в конфигурации проекта выбирает набор правил и добавляет свои regex-правила:

```js
utr: {
    lint: {
        ruleset: "ste100", // "ste100" (английский, по умолчанию) или "ru-utr" (русский)
        maxWords: 20,
        allowedWords: ["payload"],
        rules: [{ id: "CUSTOM-01", severity: "warning", pattern: "TODO", message: "remove TODO" }],
    },
}
```

Набор `ru-utr` (`RU-01`–`RU-09`) проверяет длину предложения, точку с запятой, канцеляризмы, глагол с отглагольным существительным, пассивный залог, сложные предложения, расплывчатые формулировки, маркетинговые слова и висячий союз.

### `atf code-lint`

Статические правила для кода Page Object:

```bash
npx atf code-lint            # находки в stdout, сводка в stderr
npx atf code-lint --json
```

- `forbidden-sleep` — фиксированная задержка (`waitForTimeout`, `sleep`) вместо явного условия.
- `weak-literal-check` — `check`, который ищет только литерал-метку (`"x" in value`, `value.includes("x")`, `toContainText("x")`), а не фактическое значение поля или состояния.
- `unreadable-file` — Page Object, который линтер не может прочитать или разобрать.

Код выхода 1, если есть хотя бы одна находка. `paths.pageHelperDirs` добавляет каталоги переиспользуемых helper-модулей в скан; они также просматриваются на наличие `@assertion`-хелперов. `lint.code.allow` в конфигурации проекта подавляет записи по пути относительно `pagesDir` или каталога helper-модулей, при необходимости — по конкретной функции:

```js
lint: { code: { allow: ["pages/legacy.ts", "pages/shop.ts:weak-label"] } },
```

Обоснованное фиксированное ожидание можно подавить inline-комментарием `// atf: allow-sleep` (TS) или `# atf: allow-sleep` (Python) на строке вызова либо строкой выше.

### Контекст рантайма и graph-навигация

Сгенерированные спеки передают фикстуры проекта в контекст Page Object:

- `runtime.buildFixture` / `runtime.apiFixture` дают `ctx.build` / `ctx.api`.
- `runtime.assertions` подключает `ctx.softAssert(cond, options)` и `ctx.knownBug(bugs, options)`. Без провайдера `softAssert` ведёт себя как `assert`, а `knownBug` ничего не подавляет; с провайдером обязателен `build`.
- `ctx.waitUntil(predicate, { timeout, interval, msg })` опрашивает предикат до истинного значения; `ctx.waitFor(target, { state, timeout })` ждёт CSS-селектор, locator Playwright или предикат (также экспортируется как `waitFor(pageOrCtx, target, options)`, `timeout` и `interval` — в секундах); `ctx.trackCleanup(callback)` (или `trackCleanup(ctx, callback)`) регистрирует очистку, которая выполняется в обратном порядке (LIFO) после `runCase` / `runChain`, даже если шаг упал.
- `ctx.state` — общий словарь на весь case/chain (`ctx.setState(key, value)` / `ctx.getState(key, fallback)`); все сегменты цепочки видят один и тот же объект.
- `ctx.skip(reason)` поднимает пропуск фреймворка: cleanup всё равно выполняется, а в цепочке пропускается только затронутый сегмент, остальные продолжают работу. Сгенерированные TypeScript-спеки переводят его в `test.skip(true, reason)`.
- `ctx.attach_text/json/bytes(name, content)` в Python и `ctx.attachText/Json/Bytes(name, content, options)` в TypeScript прикрепляют диагностику (HTTP-ответ, логи, JSON) к текущему шагу Allure; сгенерированные TypeScript-спеки сами передают `allure.attachment(...)`. В TypeScript `options` принимает `contentType` и `fileExtension`; в Python `attach_bytes` принимает `mime_type` и `extension`. Ошибки сериализации и ошибки attach-колбэка подавляются, чтобы диагностика не ломала тест.
- Данные шага после `|` могут быть JSON-объектом или массивом (`| {"timeout": 10}`); токен, начинающийся с `{` или `[`, обязан быть валидным JSON.

`runtime.graphNavigation` (`menuWaitMs`, `collapseButton`, `urlAliases`, `readySelectors`, `readyTimeout`, либо `false`, чтобы отключить) генерирует функции `open-menu-*`, `open-page-*` и `page-*-opened` по метаданным узла (`url`, `menu`, `ready`); хелперы импортируются из `runtime.graphImport` (по умолчанию — точка входа рантайма пакета). Узел может задать `ready: <селектор>` (или `readySelectors` в конфигурации — он имеет приоритет); сгенерированная навигация ждёт этот селектор после открытия страницы, `readyTimeout` — в секундах (по умолчанию 10). Сгенерированный graph Page Object несёт отпечаток `atf-generated-sha256`: `generate` перезаписывает его, пока файл не меняли руками, ручные правки сохраняет, а `verify` сообщает о расхождении.

По умолчанию у каждой таблицы свой Page Object; `page-object: <table-id>` в заголовке таблицы позволяет нескольким таблицам модели использовать один файл Page Object (например, когда на одной странице UI две таблицы). Переиспользуемые методы helper-модулей можно помечать `@assertion` (TypeScript) или `@assertion` из `ai_autotest_framework.runtime` (Python), а обычную функцию TypeScript — обёрткой `const helper = assertion(fn)`. Для вызовов методов (`obj.method()`) засчитываются только явно помеченные хелперы, поэтому имя метода случайно не совпадёт с функцией того же файла. Вызов обёртки можно пометить inline: `# atf: assertion` (Python) или `// atf: assertion` (TypeScript) на строке вызова или строкой выше, если вызов скрыт за динамической диспетчеризацией. `paths.pageHelperDirs` указывает, где искать такие модули. Page Object с динамической регистрацией ключей может объявить `PAGE_ACTIONS` / `PAGE_CHECKS` (массив или ключи объекта), чтобы для них не дописывались стабы и не возникал drift; ключ манифеста, которого нет в модели, по-прежнему репортится как лишний.

Дубликаты action/check отклоняются runtime-реестром и диагностируются в `verify` / `check`. Таблица или кейс может задать `standalone: false` (синоним `link-only: true`): целевой кейс цепочки генерируется только как сегмент цепочки, без отдельного запуска. `standalone: false` — ошибка, если кейс не является целью link'а или в модели нет графа: тест не был бы сгенерирован. Для link-переходов из direct-страниц (`menu-source: false`) автоматически синтезируется переход `open-page-*`, если у целевого узла есть статический URL. Linked-цепочка собирает `tableFixtures`, `tableMarkers`, `fixtures:` и `markers:` со всех таблиц и кейсов, участвующих в цепочке. Таблица с `node: none` не привязывается к графу: её кейсы выполняются из Page Object таблицы без шагов маршрута, а `screens:` участвуют в полноте и обратном покрытии маршрутов. Данные шагов и ожиданий могут ссылаться на `ctx.state` через `Data.ref("key")` или `{"$state": "key"}` / `{"$ref": "key"}`; значения подставляются при каждом action/check, включая сегменты linked-цепочек.

Извлечение obligations из UTR игнорирует inline-код и литералы в кавычках (`disabled`, `hidden` в UI-подписях не создают обязательств) и поддерживает `utr.ignorePatterns` для дополнительных проектных терминов. Термины ветвлений по-прежнему берутся из исходного текста, поэтому альтернативы в кавычках остаются доказуемыми. Для встроенных русских negative/boundary/branch-паттернов задайте `utr.obligationRuleset: "ru-utr"` (или `"auto"`, чтобы следовать `utr.lint.ruleset`); `ru-utr` также принимает формулировки «ошибка» и «не сохранён». Флаг `utr.strictBranchCoverage: true` требует, чтобы альтернативы ветвления доказывались разными шагами или ожиданиями, а не одной общей фразой.

Дубликаты кодов требований — ошибка во всех командах, а не только в `atf check`.
## Документы требований

Требования — это Markdown-таблицы:

```markdown
| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `AUTH-LOGIN-01` | A guest signs in with an email and a password. | guest | /login | UI | guest |
```

Столбец `Check` — это вид требования: `UI` для требования, которое обязан покрыть e2e-кейс, или другое значение (например, `reference`) для требования, доказанного юнит-тестами. Необязательный столбец `Visibility` называет роли, которые видят требование.

`docs/requirements/index.md` — каталог эпиков: код эпика, имя, фичи. Коды имеют вид `EPIC-FEATURE-NN`. Имена эпиков и фич фреймворк читает из каталога.

## Вендоренные скиллы

Каталог `vendor/` хранит два скилла под лицензией MIT, закреплённые для стабильности:

- `vendor/russian-utr-skill/` — русский УТР (упрощённый технический русский, на принципах ГОСТ Р 58049-2017).
- `vendor/asd-ste100-skill/` — английский аналог на основе ASD-STE100 (Simplified Technical English), автор Dustin Yuchen Teng.

Оба скилла — справочный материал для авторов и ИИ-агентов; во время работы фреймворк их не загружает. `atf utr-lint` реализован нативно в обоих пакетах (TypeScript и Python) и не запускает скрипты из `vendor/`.

Происхождение, коммит и лицензия — в `PROVENANCE.md` в каждом каталоге.

## Лицензия

MIT. См. [LICENSE](LICENSE).

## Python-проекты

Для проектов на pytest + Playwright + Allure установите Python-пакет:

```bash
pip install ai-autotest-framework
# с pytest, pytest-playwright, playwright, allure-pytest и pytest-subtests для сгенерированных тестов:
pip install "ai-autotest-framework[runtime]"
# или из локальной копии:
pip install -e ".[runtime,dev]"
# или из репозитория по тегу:
pip install "ai-autotest-framework[runtime] @ git+https://github.com/vsofin/ai-autotest-framework@v0.9.0"
```

Ядро фреймворка не имеет runtime-зависимостей. Сгенерированным Python-спекам нужны `pytest`, `pytest-playwright`, `allure-pytest` и `pytest-subtests` (для цепочек сценариев), а также `playwright` — всё это ставит extra `runtime`. Браузеры Playwright нужно установить отдельно: `python -m playwright install chromium`.

Конфигурация — `atf.config.py` (также поддерживаются `atf.config.json` и `atf.config.toml` на Python 3.11+). Запускайте `atf` или `atf-py` (тот же CLI под именем без коллизии, если в `PATH` уже есть npm-бинар `atf`), либо `python -m ai_autotest_framework`; команды те же (`parse|generate|verify|check|...`). Относительные пути разрешаются относительно файла конфигурации.
Подробности: [docs/python.md](docs/python.md), пример: [examples/basic-py](examples/basic-py).

## Шаги Allure в TypeScript

Сгенерированные TypeScript-спеки передают в `runCase` колбэк `step: (name, body) => allure.step(name, body)`. Используйте раннер из пакета `ai-autotest-framework/step` (пример `e2e/step.ts` его реэкспортирует) либо в своём `runCase` оборачивайте каждый action/check через `context.step`:

```ts
import { runCase } from "ai-autotest-framework/step";
```

Если `context.step` передан, `runCase` создаёт отдельный шаг на каждый шаг модели и каждое ожидание. Без него действия и проверки выполняются, но шаги в Allure не появятся.
