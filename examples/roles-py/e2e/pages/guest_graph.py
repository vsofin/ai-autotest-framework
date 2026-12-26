"""Page Object графа guest: переходы публичной части (пункты главного меню).

Ключи open-menu-<узел> синтезированы из поля menu: узлов графа.
"""

from ai_autotest_framework.runtime import define_page

actions, checks, action, check = define_page()


@action("open-menu-signin")
def _open_menu_signin(ctx, data=None):
    ctx.page.get_by_test_id("menu-signin").click()


@action("open-menu-search")
def _open_menu_search(ctx, data=None):
    ctx.page.get_by_test_id("menu-search").click()
