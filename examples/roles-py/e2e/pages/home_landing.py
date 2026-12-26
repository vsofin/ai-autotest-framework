"""Page Object таблицы home.landing (граф guest, узел home, положительная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("open-the-home-page")
def _open_the_home_page(ctx, data=None):
    ctx.page.goto("/")


@check("the-home-title-is-visible")
def _home_title_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("home-title")).to_be_visible()


@check("the-sign-in-menu-item-is-visible")
def _sign_in_menu_item_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("menu-signin")).to_be_visible()
