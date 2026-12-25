# Релиз

Пошаговая инструкция выпуска пакета `ai-autotest-framework` в npm и PyPI. Версия должна совпадать в `package.json` и `pyproject.toml`.

## 1. Подготовка и проверки

1. Обновите версию `X.Y.Z` в `package.json` и `pyproject.toml` (при необходимости — `package-lock.json`: `npm install --package-lock-only`).
2. Запустите локальные проверки:

```bash
npm ci
npm run typecheck && npm test && npm run build
python -m build --outdir dist-py
python -m twine check dist-py/*
```

`python -m build --outdir dist-py` создаёт `dist-py/ai_autotest_framework-X.Y.Z.tar.gz` и `dist-py/ai_autotest_framework-X.Y.Z-py3-none-any.whl` (отдельный каталог, потому что `dist/` занят сборкой TypeScript); `twine check` проверяет метаданные и README.
3. Убедитесь, что CI на `main` зелёный, а `git status` не содержит незакоммиченных изменений.

## 2. Коммит, тег и публикация через workflow

```bash
git commit -am "Release vX.Y.Z"
git tag vX.Y.Z
git push origin main
git push origin vX.Y.Z
```

Тег `v*` запускает `.github/workflows/release.yml`:

- `build` — `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, `npm pack`, затем `python -m build --outdir dist-py` и `twine check dist-py/*`; артефакты `npm-package` и `python-dist` передаются дальше.
- `publish-npm` — публикует tarball в npm с `--provenance --access public` через trusted publishing (OIDC); секрет `NPM_TOKEN` не используется. Для первого релиза нового пакета см. раздел 6.
- `publish-pypi` — публикует wheel и sdist в PyPI через trusted publishing (OIDC, environment `pypi`).

## 3. GitHub Release

После успешного workflow создайте GitHub Release для тега `vX.Y.Z`:

```bash
gh release create vX.Y.Z --title "vX.Y.Z" --generate-notes dist-py/* ai-autotest-framework-X.Y.Z.tgz
```

Или через веб-интерфейс: Releases → Draft a new release → тег `vX.Y.Z`, описание изменений, при необходимости приложить собранные артефакты.

## 4. Проверка после публикации

```bash
npm install --save-dev ai-autotest-framework@X.Y.Z
pip install ai-autotest-framework==X.Y.Z
pip install "ai-autotest-framework[runtime]==X.Y.Z"
npx atf --help
atf --help
```

## 5. Настройка PyPI trusted publishing

Токены PyPI не нужны: workflow использует OIDC.

1. На PyPI: Account settings → Publishing → Add a new pending publisher (для первого релиза) либо Project → Publishing (для последующих):
   - владелец: `vsofin`;
   - репозиторий: `ai-autotest-framework`;
   - workflow: `release.yml`;
   - environment: `pypi`.
2. В GitHub: Settings → Environments → создайте окружение `pypi` (при желании добавьте required reviewers или ограничьте ветки/теги).
3. Job `publish-pypi` уже содержит `environment: pypi` и `permissions: id-token: write`; шаг `pypa/gh-action-pypi-publish@release/v1` публикует содержимое `dist/`.

## 6. Первая публикация в npm и trusted publishing

npm не позволяет настроить trusted publishing (OIDC) для пакета, которого ещё нет в реестре, поэтому первый релиз нового пакета публикуется вручную с 2FA. Дальнейшие релизы идут через workflow без токенов.

1. Включите двухфакторную аутентификацию в аккаунте npm (Account settings → Two-factor authentication): без неё npm не разрешает создавать и публиковать пакеты. Для CLI удобнее всего приложение с TOTP-кодами.
2. Войдите в npm и опубликуйте текущую версию из корня репозитория:

```bash
npm login
npm publish --access public
```

   При режиме 2FA `auth-and-writes` команда запросит одноразовый код; его можно передать и флагом `--otp=<code>`. Ручная публикация не создаёт provenance.
3. Проверьте, что пакет появился в реестре: `npm view ai-autotest-framework version`.
4. На npmjs.com откройте пакет → Settings → Trusted Publisher → GitHub Actions и заполните:
   - Organization or user: `vsofin`;
   - Repository: `ai-autotest-framework`;
   - Workflow filename: `release.yml`;
   - Allowed actions: включите `npm publish` (для новых конфигураций по умолчанию разрешён только `npm stage publish`).
5. Новая конфигурация trusted publisher действует 2 дня: в этот срок нужно успешно опубликовать следующую версию через workflow (например, `v0.3.0`), иначе конфигурацию придётся удалить и создать заново.
6. После этого `publish-npm` работает без секретов: job выдаёт `permissions: id-token: write`, npm CLI (>= 11.5.1, Node >= 22.14) автоматически получает OIDC-токен GitHub Actions, а provenance создаётся автоматически. Секрет `NPM_TOKEN` больше не нужен — удалите его из Settings → Secrets and variables → Actions. Когда trusted publishing заработает, в настройках пакета можно выбрать Settings → Publishing access → Require two-factor authentication and disallow tokens.

Granular access token с bypass 2FA ещё можно использовать для прямой публикации до 28 февраля 2027 года, но npm прекращает поддержку такой публикации; для автоматических релизов используйте trusted publishing.
