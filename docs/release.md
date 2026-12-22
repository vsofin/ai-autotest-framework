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
- `publish-npm` — публикует tarball в npm с `--provenance --access public`.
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

## 6. Настройка `NPM_TOKEN` для npm

1. На npmjs.com создайте токен с правом публикации пакета: Access Tokens → Generate New Token → Granular Access Token (packages: read and write) либо Automation token.
2. В GitHub: Settings → Secrets and variables → Actions → New repository secret с именем `NPM_TOKEN`.
3. Job `publish-npm` использует `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` и `--provenance`; для provenance в job выдано `permissions: id-token: write`, а в `package.json` указан `repository`.
4. Первый релиз создаёт пакет в реестре; дальнейшие релизы требуют только нового тега.

Альтернатива: npm Trusted Publishing (OIDC) — привяжите репозиторий и workflow `release.yml` в настройках пакета на npm; тогда `NODE_AUTH_TOKEN` можно убрать.
