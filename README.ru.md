# AI Autotest Framework

[English version](README.md)

**Создавайте полные UI E2E-автотесты одним промптом или изменением требований — и получайте детерминированное доказательство, что покрытие действительно полное.**

ИИ-агенты быстро пишут Playwright-тесты, но без детерминированных проверок невозможно быть уверенным, что сгенерированный набор покрывает каждое требование, проверяет негативные и граничные сценарии, содержит настоящие `expect()` вместо пустых заглушек и не оставляет непокрытых экранов в интерфейсе.

**AI Autotest Framework (`atf`)** превращает требования и текстовую тест-модель в замкнутый, машинно-проверяемый контракт:

1. Вы меняете таблицу требований в Markdown (или даёте ИИ-агенту один промпт на добавление фичи и автотестов).
2. Агент создаёт или обновляет компактные тест-кейсы `*.model.md` и реализует методы Page Object.
3. `atf generate`, `atf verify` и `atf check` детерминированно доказывают, что каждое требование, каждая роль, каждое негативное/граничное/ветвящееся обязательство, каждый маршрут и каждый `data-testid` реально покрыты — осмысленными проверками и минимальным набором без дублей.

Если конвейер прошёл — полнота покрытия подтверждена алгоритмами, а не обещанием модели.

Фреймворк не привязан к конкретному проекту. Любой TypeScript-проект подключает пути, роли, фикстуры окружения и адаптеры исходного кода через один файл `atf.config.mjs`.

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
- **Невозможно «схалтурить».** Агент не сможет закрыть покрытие заглушкой `throw new NotImplemented`, пустой функцией, `expect(true).toBe(true)` или формальным `toBeTruthy()` — AST-анализ TypeScript отклонит такие проверки.
- **Невозможно забыть крайние случаи.** Запреты, ограничения и ветвления из текста требований автоматически извлекаются как обязательства, которые должны быть доказаны шагами и ожиданиями кейсов.
- **Нет непокрытого UI.** Обратное покрытие сканирует маршруты приложения и атрибуты `data-testid` в исходниках UI и сообщает обо всём, что не затронуто тестами.
- **Тесты ревьюятся как текст.** Тест-кейс — это несколько строк Markdown в обычном `git diff`.

## Как доказывается полнота покрытия: алгоритмы и библиотеки

Уверенность в 100% покрытии UI E2E достигается детерминированным статическим анализом, графовыми и оптимизационными алгоритмами — без эвристических «оценок на глаз» и без самопроверки LLM.

### Алгоритмы

| Гарантия | Алгоритм / метод | Модуль / команда |
| --- | --- | --- |
| **Однозначность требований** | Детерминированный линтер контролируемого языка на подмножестве **ASD-STE100** (Simplified Technical English) и правилах структуры таблиц **УТР** (`STE-01`–`STE-07`, `UTR-01`–`UTR-03`): длина предложений, пассивный залог, размытые формулировки, сокращения, фразовые глаголы, номинализации, коды требований и ширина таблиц. | `typescript/src/utr-lint.ts` (`atf utr-lint`) |
| **Корректная детерминированная тест-модель** | Построчный **парсер Markdown DSL** с точной диагностикой `файл:строка`, валидацией генераторов данных, **транслитерацией в латиницу** (`typescript/src/translit.json`), детерминированным построением slug-ключей, суффиксированием коллизий и проверкой конфликтов явных `#id`. | `typescript/src/text-model.ts`, `typescript/src/keys.ts` (`atf parse`) |
| **Отсутствие дрейфа между моделью и спеками** | **Идемпотентный кодогенератор** Playwright `*.spec.ts` и заготовок Page Object (`pages/*.ts`) в паре с посимвольной сверкой с нормализацией переводов строк (`sameText`, `diffLine`). | `typescript/src/codegen.ts`, `typescript/src/text.ts` (`atf generate`, `atf verify`) |
| **Реальные проверки вместо заглушек и формальных assert** | **Обход AST TypeScript** (`ts.createSourceFile` + рекурсивный обход узлов) по каждому методу Page Object. Классифицирует функции на `implemented`, `stub` (`throw new NotImplemented`) и `weak` (нет `expect()`, тривиальные матчеры `toBeTruthy` / `toBeDefined` / `.not.toBeNull()`, тавтологии вроде `expect(true).toBe(true)`). | `typescript/src/page-ast.ts` (`atf check`, `atf completeness`) |
| **Уровень 1 — Контрактная полнота** | **Реляционная сверка множеств** между требованиями, ролями, нормализованными маршрутами (`normalizeRoute`), кейсами модели и статусами Page Object. Проверяет полную (`every`, а не `some`) автоматизацию каждого активного UI-требования, наличие привязанных ожиданий `req:` и трассировку не-UI (`reference`) требований в юнит-тесты (`// req: CODE`). | `typescript/src/completeness.ts`, `typescript/src/requirements.ts`, `typescript/src/coverage.ts` |
| **Уровень 2 — Покрытие семантических обязательств** | **Извлечение обязательств из текста требований** по шаблонам в три класса: **негативные** (запреты, отказы, ошибки), **граничные** (пределы, диапазоны, пустые/максимальные значения) и **ветвления** (альтернативы, условия). Сопоставляет каждое обязательство с корпусом шагов, данных и ожиданий связанных кейсов. Языконезависимо, шаблоны настраиваются через `utr`. | `typescript/src/utr-obligations.ts` (`atf completeness`, `atf check`) |
| **Уровень 3 — Обратное покрытие кода UI** | **AST- и исходное сканирование** маршрутов приложения и атрибутов `data-testid` в исходниках UI (`typescript/src/ts-app.ts`), сверка с использованием `data-testid` в Page Object и тестовых хелперах (`typescript/src/page-ast.ts`). Строгий гейт `testid-policy.json` требует осмысленного обоснования (`MIN_REASON >= 8` символов) для каждого непокрытого `data-testid`. | `typescript/src/ts-app.ts`, `typescript/src/testid-gate.ts`, `typescript/src/completeness.ts` |
| **Минимальный набор без избыточных кейсов** | **Жадный алгоритм покрытия множества (Greedy Set Cover)** по элементам покрытия (`req:<CODE>`, `role:<CODE>:<role>`, `obl:<CODE>:<kind>`). Делит кейсы на `essential` (единственный покрывает элемент), `selected` (выбран жадным алгоритмом), `redundant` (полностью перекрыт другими кейсами) и `service`, а также выявляет пробелы (`gaps`). | `typescript/src/optimal.ts` (`atf optimal`, `atf check`) |
| **Защита от деградации (храповик)** | **Монотонный ratchet-baseline**: сравнивает текущее число пробелов, слабых проверок и избыточных кейсов с зафиксированным базовым уровнем; любой рост роняет CI. | `typescript/src/baseline.ts` (`atf check`, `atf completeness`, `atf optimal`) |
| **Сквозная трассируемость и проверка прогона** | **Двунаправленный граф прослеживаемости** (`Требование → Кейс → Шаг → Функция Page Object`) + **разбор результатов Allure (JSON)** для привязки фактических итогов прогона Playwright к кодам требований. | `typescript/src/traceability.ts`, `typescript/src/results.ts`, `typescript/src/manifest.ts`, `typescript/src/coverage.ts` |

### Библиотеки и стек

Ядро фреймворка намеренно минималистично по зависимостям, чтобы проверки были быстрыми, переносимыми и детерминированными:

- **`typescript` (`^5.9.3`) — TypeScript Compiler API** (единственная runtime-зависимость): обеспечивает AST-анализ Page Object, поиск слабых проверок, извлечение `data-testid` из TSX/TS-исходников и сканирование ссылок на требования в коде.
- **Стандартная библиотека Node.js (`>=22.6`)**: `node:fs`, `node:path`, `node:url`, `node:test` — работа с файлами, CLI и модульные тесты без стороннего «шума».
- **Playwright (`@playwright/test`)**: целевой раннер для сгенерированных `*.spec.ts` и Page Object (ставится в проекте-потребителе, ядру фреймворка не требуется).
- **Allure Results (JSON)**: стандартный формат отчётов прогона, который читают `atf results` и `atf coverage`, чтобы доказывать, что требование не только автоматизировано, но и прошло в последнем запуске.
- **Стандарты контролируемого языка (`vendor/`)**: MIT-скиллы **ASD-STE100** (Simplified Technical English) и **Русский УТР** (на принципах ГОСТ Р 58049-2017) для авторов и ИИ-агентов.

## Состояние

Предварительный релиз (`0.2.x`). Публичный API достаточно стабилен для внешних проектов, но может меняться в минорных версиях. Пакет распространяется через npm и PyPI под именем `ai-autotest-framework`; этот выпуск можно установить с GitHub-тега `v0.2.1`.

## Установка

```bash
npm install --save-dev ai-autotest-framework
npx atf --help
```

Либо напрямую из репозитория по тегу:

```bash
npm install --save-dev "github:vsofin/ai-autotest-framework#v0.2.1"
```

Требования: Node.js 22.6 или новее, TypeScript 5.9 (ставится как зависимость). Playwright (`@playwright/test`) и `allure-js-commons` нужны сгенерированным TypeScript-спекам, а не ядру фреймворка:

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

Дальше:

```bash
npx atf parse        # model/model.json + сводка
npx atf generate     # спеки и заготовки Page Object
npx atf verify       # падает при расхождении сгенерированных файлов с моделью
npx atf check        # полный статический конвейер полноты
```

В репозитории два примера: `examples/basic-ts` — пример только для гейтов `parse`, `generate`, `verify`, `check` и `utr-lint` (без Playwright-конфига и тестовых зависимостей), а `examples/basic-py` — запускаемый пример на pytest.

## Формат модели

Один файл — одна таблица (экран или раздел). Имя файла: `<table.id>.model.md`.

| Строка | Значение |
| --- | --- |
| `# table: <id>` | Идентификатор таблицы, строчный с точками (`auth.login`). Обязателен. |
| `title: <text>` | Человеческий заголовок. Необязателен. |
| `role: <role>[, <role>]` | Роли таблицы. Обязательны. |
| `tags: <tag>, ...` | Теги, наследуемые всеми кейсами. Необязательны. |
| `path: /a -> /b` | Цепочка экранов. Формат `Title (/url) -> Title (/url)` тоже допустим. |
| `## tc<N>: <title> [REQ-...] @tag` | Кейс. Коды требований и теги необязательны. |
| `- <step text> [#id] [\| "data"]` | Шаг. Явный id стабилизирует имя сгенерированной функции. |
| `  => <text> [REQ-...] [\| "data"]` | Ожидание шага выше. |

Ячейка данных принимает литерал (`"user@example.com"`), число или вызов встроенного генератора (`Data.text()`, `Data.digits()`, `Data.email()`, `Data.int(min, max)`, `Data.oneOf(...)`, `Data.date(minYear, maxYear)`, `Data.env(name, fallback)`). У шага может быть несколько ожиданий.

### Лёгкая точка входа рантайма (`ai-autotest-framework/runtime`)

Воркеры тестов и лёгкие скрипты могут импортировать рантайм-хелперы из `"ai-autotest-framework/runtime"` без загрузки `typescript` и `node:fs`:

```ts
import { GENERATORS, createData, keyOf } from "ai-autotest-framework/runtime";

export { GENERATORS };
export const Data = createData({ emailDomain: "my-project.test" });
```

Экспортируемые символы: `transliterate`, `slug`, `keyOf`, `Data`, `GENERATORS`, `createData`, `normalizeEol`, `sameText`, `diffLine`. Точка входа — **только для Node** (не browser-entry), так как `data.ts` использует `node:crypto` и `process.env`. Приоритет домена почты в `createData`: `options.emailDomain` → `process.env.ATF_EMAIL_DOMAIN` → `"example.test"`, при общем счётчике `serial` на процесс. Функции парсера (`resolveKeys`, `isRedundantId`) остаются в корневом экспорте.

Парсер сообщает проблемы с файлом и строкой. `atf parse` завершается с ненулевым кодом при проблемах, а `atf generate` не работает с битой моделью.

## Команды

| Команда | Что делает |
| --- | --- |
| `atf parse` | Разбирает `*.model.md` в `model/model.json`; печатает сводку. |
| `atf generate` | Генерирует Playwright-спеки и заготовки Page Object. |
| `atf verify` | Падает, если сгенерированные файлы отличаются от модели. |
| `atf diff` | Показывает структурную разницу с закоммиченной моделью. |
| `atf check` | Полный статический конвейер (модель, покрытие, полнота, минимальный набор). |
| `atf coverage` | Покрытие требований: кейс → автоматизация → последний прогон. |
| `atf completeness` | Трёхуровневый контракт полноты требований. |
| `atf optimal` | Минимальный набор кейсов (set cover) и избыточные кейсы. |
| `atf traceability` | Связи «требование → кейс → шаг → функция Page Object». |
| `atf manifest` | Манифест требований и кейсов для CI и отчётности. |
| `atf results` | Манифест последнего прогона из результатов Allure. |
| `atf utr-lint` | Проверка текста требований по Simplified Technical English. |

Глобальная опция `--config=path` выбирает файл конфигурации; по умолчанию — `atf.config.mjs` в рабочем каталоге.

### `atf check`

Статический конвейер проверяет:

1. Модель разбирается, и все коды требований существуют.
2. У каждого активного UI-требования есть хотя бы один кейс.
3. Каждый кейс автоматизирован и содержит осмысленную проверку (без слабого `expect()`).
4. Заготовки Page Object реализованы.
5. Обязательства из текста требований (негативные, граничные, ветвления) покрыты.
6. Набор кейсов близок к минимальному: избыточные кейсы и пробелы покрытия.
7. Использование `data-testid` соответствует политике проекта.

### `atf utr-lint`

Английский аналог русского УТР (упрощённый технический русский). Линтер применяет детерминированное подмножество Simplified Technical English (ASD-STE100) и проверяет структуру таблиц требований:

```bash
npx atf utr-lint                    # строгий режим для docs/requirements
npx atf utr-lint docs/requirements --mode=normal
npx atf utr-lint --json
```

Правила: длинные предложения, точки с запятой, пассивный залог, размытые слова, сокращения, фразовые глаголы, номинализации, а также проверки таблиц (ширина строки, битые коды, пустые ячейки). Код выхода 1 при ошибках. Линтер проверяет только форму и никогда не меняет смысл. Таблица правил и настройка шаблонов обязательств для другого языка — в [docs/utr.md](docs/utr.md).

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

Оба скилла — справочный материал для авторов и ИИ-агентов. Сам фреймворк не запускает Python: английский линтер написан на TypeScript.

Происхождение, коммит и лицензия — в `PROVENANCE.md` в каждом каталоге.

## Лицензия

MIT. См. [LICENSE](LICENSE).

## Python-проекты

Для проектов на pytest + Playwright + Allure установите Python-пакет:

```bash
pip install ai-autotest-framework
# с pytest, pytest-playwright, playwright и allure-pytest для сгенерированных тестов:
pip install "ai-autotest-framework[runtime]"
# или из локальной копии:
pip install -e ".[runtime,dev]"
# или из репозитория по тегу:
pip install "ai-autotest-framework[runtime] @ git+https://github.com/vsofin/ai-autotest-framework@v0.2.1"
```

Ядро фреймворка не имеет runtime-зависимостей. Сгенерированным Python-спекам нужны `pytest`, `pytest-playwright` и `allure-pytest` (а также `playwright`) — их ставит extra `runtime`.

Конфигурация — `atf.config.py`, команды те же (`atf parse|generate|verify|check|...`; `atf-py` — тот же CLI под именем без коллизии, если в `PATH` уже есть npm-бинар `atf`).
Подробности: [docs/python.md](docs/python.md), пример: [examples/basic-py](examples/basic-py).

## Шаги Allure в TypeScript

Сгенерированные TypeScript-спеки передают в `runCase` колбэк `step: (name, body) => allure.step(name, body)`. Используйте раннер из пакета `ai-autotest-framework/step` (пример `e2e/step.ts` его реэкспортирует) либо в своём `runCase` оборачивайте каждый action/check через `context.step`:

```ts
import { runCase } from "ai-autotest-framework/step";
```

Если `context.step` передан, `runCase` создаёт отдельный шаг на каждый шаг модели и каждое ожидание. Без него действия и проверки выполняются, но шаги в Allure не появятся.
