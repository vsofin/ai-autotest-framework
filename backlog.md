# Backlog: средние проблемы

Источник — код-ревью обеих реализаций (`typescript/src/**` — TypeScript, `python/src/ai_autotest_framework/**` — Python).
Высокоприоритетные проблемы сюда не входят: они исправлены в ветке `fix/high-priority-and-unity`.
Каждая запись проверена по текущему коду ветки, а не по памяти отчёта.

Статусы:

- ✅ — исправлено в этой ветке;
- 🟡 — исправлено частично, остаток описан ниже;
- ⬜ — открыто.

## Сводка

| ID | Проблема | Статус |
| --- | --- | --- |
| M-01 | Опции CLI через пробел (`--mode normal`) теряются | ⬜ |
| M-02 | `config.dataGenerators` не работает | ✅ |
| M-03 | Screen режется по-разному в TS и Python | ✅ |
| M-04 | Python `_normalize_keys` портит id таблиц | ✅ |
| M-05 | TS не видит `.tsx`/`.vue`/`.html` и нестандартные testid | 🟡 |
| M-06 | `atf parse` пишет `model.json` до проверки и лжёт при `--no-write` | ⬜ |
| M-07 | `check --json` выдаёт невалидный JSON | ⬜ |
| M-08 | Python пишет артефакты и сгенерированные файлы с CRLF | ✅ |
| M-09 | Python CLI не ловит исключения (traceback вместо exit 2) | ✅ |
| M-10 | TS `validateConfig` не требует `runtime` | ✅ |
| M-11 | Относительный `modelSource` в TS резолвится от cwd | ✅ |
| M-12 | `updateBaseline` в TS не создаёт каталог | ✅ |
| M-13 | Дыры в подсчёте утверждений (TS и Python) | ⬜ |
| M-14 | Обязательства считаются неверно (спаны и `lastIndex`) | ⬜ |
| M-15 | Парсер требований не игнорирует fenced-блоки | ⬜ |
| M-16 | `NotImplemented` несёт текст шага, а парсер результатов ждёт ключи | ⬜ |
| M-17 | `formatTextModelTable` теряет пустые данные | ⬜ |
| M-18 | TS-спек хардкодит импорт страниц; `allure-js-commons` не поставляется | 🟡 |
| M-19 | Примеры не запускаемы как тесты | 🟡 |
| M-20 | Мелочи контракта и упаковки | 🟡 |

## Открытые проблемы

### M-01 ⬜ Опции CLI через пробел теряются в обеих реализациях

- **Где:** `typescript/src/cli-options.ts:7-14`, `python/src/ai_autotest_framework/cli_options.py:10-16`.
- **Симптом:** распознаётся только `--name=value`. `atf utr-lint --mode normal` молча работает в `strict`; `atf coverage --min 80` превращается в `Number(true) === 1`; так же теряются `--req CODE`, `--out FILE`, `--allure DIR`.
- **Почему важно:** ошибка молчит и меняет смысл команды — худший класс багов в CLI-гейте.
- **Что сделать:** в обоих парсерах принимать `--name value`, когда следующий аргумент не начинается с `--`; для флагов без значения оставить текущее поведение. Добавить парный тест в `typescript/tests/` и `python/tests/`.

### M-05 🟡 TS не видит `.tsx`/`.vue`/`.html` и нестандартные testid

Исправлено в ветке: `typescript/src/page-ast.ts` теперь обходит `.ts/.tsx/.js/.jsx/.vue/.html`, `readPageModuleText` читает `.tsx`, `typescript/src/ts-app.ts:45` принимает id вида `[A-Za-z0-9_.:-]+`, файловый роутер учитывает `.vue`.

Осталось:

- **const-карта в том же файле не резолвится.** `typescript/src/ts-app.ts:36-37` в комментарии обещает поддержку `data-testid={TEST_IDS.SUBMIT}`, когда карта объявлена в том же файле, но `typescript/src/ts-app.ts:41,73` читает только переданный `constValues`. Либо реализовать сбор `const X = {...}` из файла, либо убрать обещание из комментария.
- **`/* @req CODE-1 */` без двоеточия не матчится.** `typescript/src/ts-app.ts:92` требует `req\s*:`. Привести к паритету с Python или явно задокументировать единственный синтаксис.

### M-06 ⬜ `atf parse` пишет `model.json` до проверки проблем и лжёт при `--no-write`

- **Где:** `typescript/src/cli.ts:185-198`, `python/src/ai_autotest_framework/cli.py:110-126`.
- **Симптом:** файл пишется до проверки `problems`, поэтому последний корректный `model.json` перезаписывается частичным; при `--no-write` файл не создаётся, но строка `Model written: …` всё равно печатается.
- **Что сделать:** писать только при `problems.length === 0`; при `--no-write` печатать другую строку (или ничего).

### M-07 ⬜ `check --json` не выдаёт валидный JSON

- **Где:** `typescript/src/cli.ts:244-260`, `python/src/ai_autotest_framework/cli.py:171-188`.
- **Симптом:** перед документом печатается строка `Check: active UI …`, поэтому `atf check --json | jq` падает.
- **Что сделать:** при `--json` печатать только JSON (строку сводки — в stderr или не печатать вовсе).

### M-13 ⬜ Дыры в подсчёте утверждений

- **TS:** `typescript/src/page-ast.ts:84` считает вызов любого хелпера `expect*`/`assert*` утверждением, не заглядывая в тело — пустой `expectReady()` делает проверку `implemented`.
- **Python:** `python/src/ai_autotest_framework/page_ast.py:103-147,263-273` спускается во вложенные функции и считает утверждения никогда не вызываемого кода.
- **Что сделать:** в TS — резолвить тело хелпера в пределах модуля (как в Python) и требовать хотя бы одно реальное утверждение; в Python — не считать утверждения вложенных функций, которые не вызываются из проверяемой функции.

### M-14 ⬜ Обязательства считаются неверно

- **Частично перекрывающиеся boundary-спаны.** `typescript/src/utr-obligations.ts:182` отбрасывает только полностью вложенные спаны, поэтому «at most 5 items» даёт два обязательства («at most 5» и «5 items»). Нужно сливать пересекающиеся интервалы.
- **`lastIndex` у config-регулярок.** `extractObligations` сбрасывает `lastIndex` (`typescript/src/utr-obligations.ts:167,200,204`), но `obligationSignal` (`typescript/src/utr-obligations.ts:321,327,330`) вызывает `.test()` на пользовательских паттернах с флагом `g` без сброса — на нескольких одинаковых требованиях `covered` чередуется.
- **Паритет:** проверить, что Python-эквивалент ведёт себя так же после правки TS.

### M-15 ⬜ Парсер требований не игнорирует fenced-блоки

- **Где:** `typescript/src/requirements.ts:75-108`, `python/src/ai_autotest_framework/requirements.py:94`.
- **Симптом:** таблицы внутри ``` разбираются как реальные требования, тогда как `utr-lint` их пропускает. Пример в документации добавляет фантомное требование.
- **Что сделать:** вести счётчик открытых ``` и пропускать строки внутри блока в обеих реализациях.

### M-16 ⬜ `NotImplemented` несёт текст шага, а парсер результатов ждёт ключи

- **Где:** `typescript/src/step.ts:9-14` (`not implemented: ${step}`) против `typescript/src/results.ts:47-65` (режет сообщение по запятым на псевдо-ключи).
- **Симптом:** текст шага с запятой превращается в набор «ключей», и отчёт `results` показывает мусор.
- **Что сделать:** передавать в исключение ключ (`modelStep.id ?? slug(modelStep.text)`) и/или добавить в результат отдельное поле с ключом, чтобы парсер не разбирал текст.

### M-17 ⬜ `formatTextModelTable` теряет пустые данные

- **Где:** `typescript/src/text-model.ts:560,567` — проверка на истинность, поэтому `| ""` исчезает при обратном рендере.
- **Что сделать:** проверять `!== null && !== undefined`, а не truthiness.

### M-18 🟡 Импорт страниц и зависимости сгенерированного спека

Исправлено в ветке: TS-спек больше не хардкодит `../pages/${table.id}` — `pagesImportSpecifier` (`typescript/src/codegen.ts`) считает относительный путь от `specsDir` к `pagesDir` либо берёт `runtime.pagesImport`; `definePage` и `NotImplemented` экспортируются из `ai-autotest-framework/runtime`.

Осталось:

- Сгенерированный спек импортирует `allure-js-commons` (`typescript/src/codegen.ts:147`), которого нет ни в `dependencies`, ни в `peerDependencies` пакета. В этой ветке зависимость описана в разделах установки `README.md` / `README.ru.md` (её ставит проект, а не ядро). Осталось решить, объявлять ли её как `peerDependencies`.

### M-19 🟡 Примеры не запускаемы как тесты

Исправлено в ветке: в `examples/basic-py` добавлены `e2e/conftest.py` (фикстуры `guest`/`user`) и `pytest.ini` (`pythonpath = .`, `testpaths = e2e/specs`).

Осталось:

- `examples/basic-ts`: нет Playwright-конфига и зависимостей (`@playwright/test`, `allure-js-commons`), поэтому пример нельзя запустить как тест (зависимости теперь описаны в README, но в сам пример не добавлены). Либо добавить конфиг и зависимости примера, либо явно пометить пример как «только для гейтов».

### M-20 🟡 Мелочи контракта и упаковки

Исправлено в ветке: `keys.py:15-26` больше не молча теряет транслитерацию — при повреждённом `translit.json` выбрасывается понятная ошибка (паритет с TS).

Осталось:

- **`atf-py` не задокументирован** и коллидирует по имени с npm-бином `atf` (`pyproject.toml`). Либо задокументировать оба, либо оставить один `atf`.
- **Порядок обхода файлов различается:** TS сортирует через `localeCompare`, Python — по кодовым точкам. Это меняет порядок в отчётах и правило «последний побеждает» для дублей кодов. Нужно зафиксировать один порядок.
- **Python `extract_file_router_routes` включает `route.ts` (API-маршруты) в UI-маршруты** (`python/src/ai_autotest_framework/app_source.py:159`), TS — нет. Привести к паритету.
- ~~README пинит `v0.1.0`~~ — исправлено в этой ветке: разделы установки переведены на `npm install --save-dev ai-autotest-framework` и `pip install ai-autotest-framework`, git-вариант указывает на `#v0.2.0`.

## Исправлено в ветке `fix/high-priority-and-unity`

| ID | Что было | Где исправлено |
| --- | --- | --- |
| M-02 | Генераторы передавались только в ветке переопределения `modelDir` | `typescript/src/text-model.ts:497-512`, `typescript/src/model-view.ts:143,149`, `typescript/src/runner.ts:217`; `python/src/ai_autotest_framework/config.py:249-262`, `model_view.py:126-141`, `runner.py:156-162` |
| M-03 | Python резал Screen только по пробелам | `python/src/ai_autotest_framework/runner.py:285,327`, `completeness.py:175,276` — `re.split(r"[,\s]+")`, паритет с `typescript/src/runner.ts:349,386` |
| M-04 | `_normalize_keys` переводил ключи таблиц в camelCase | `python/src/ai_autotest_framework/config.py:29-53` — карты `tableFixtures`/`tableMarkers` сохраняются дословно |
| M-08 | Запись с CRLF на Windows | `newline="\n"` во всех `write_text` (13 мест в 9 файлах: `codegen.py`, `model_view.py`, `manifest.py`, `completeness.py`, `traceability.py`, `optimal.py`, `results.py`, `baseline.py`, `testid_gate.py`) |
| M-09 | Traceback вместо чистого сообщения | `python/src/ai_autotest_framework/cli.py:77,207,237` — `try/except` с выходом 2 |
| M-10 | Отсутствующий `runtime` проходил валидацию | `typescript/src/config.ts:124-129,180-197` — дефолты `RUNTIME_DEFAULTS` + строгая проверка обязательных полей |
| M-11 | Относительный `modelSource` резолвился от cwd | `typescript/src/config.ts` — резолв от файла конфига, паритет с `config.py:241-244` |
| M-12 | `ENOENT` на `--write-baseline=out/qa/base.json` | `typescript/src/baseline.ts:34` — `mkdirSync(dirname(path), { recursive: true })` |

## Что не проверено

- `python/tests` под настоящим pytest: pytest в окружении отсутствует, регрессии прогонялись самописным шимом. В CI добавлен джоб `python` (pytest + гейты примера на Ubuntu/Windows, Python 3.10/3.13) — его результат ещё не получен.
- Реальный прогон Playwright/Allure в обоих примерах.
- `python -m build` и `twine check` локально не запускались (пакеты не установлены): sdist и wheel собраны напрямую через `setuptools.build_meta` во временной копии, содержимое и метаданные проверены; в CI добавлен джоб `package`.

## Рекомендуемый порядок работ

1. M-01 — дешёво, ломает молча, затрагивает обе реализации.
2. M-06, M-07 — контракт CLI и JSON-вывод, нужны для интеграции в CI.
3. M-13, M-14, M-15, M-16, M-17 — гейт и парсеры, влияют на достоверность отчётов.
4. M-05 (остаток), M-18, M-19, M-20 — паритет и упаковка.