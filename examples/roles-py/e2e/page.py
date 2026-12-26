"""Навигация проекта: сгенерированные спеки вызывают open(page, url)."""


def open(page, url):
    return page.goto(url)
