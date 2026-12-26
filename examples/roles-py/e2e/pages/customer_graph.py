"""Page Object графа customer: явных переходов нет.

Таблицы стартового узла выполняются сразу на списке заказов, а карточку
заказа открывает шаг таблицы (route: orders).
"""

from ai_autotest_framework.runtime import define_page

actions, checks, action, check = define_page()
