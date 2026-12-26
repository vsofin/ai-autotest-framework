"""Фикстуры pytest для сгенерированных спеков примера.

Ролевая фикстура отдаёт словарь с ключом page; генератор выбирает фикстуру
по роли таблицы, а маршруты берёт из графа этой роли.
"""

import pytest


@pytest.fixture
def guest(page):
    return {"page": page}


@pytest.fixture
def customer(page):
    return {"page": page}


@pytest.fixture
def admin(page):
    return {"page": page}
