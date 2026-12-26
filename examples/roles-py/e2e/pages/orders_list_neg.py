"""Page Object таблицы orders.list.neg (граф customer, узел orders, отрицательная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("select-an-unknown-status")
def _select_an_unknown_status(ctx, data=None):
    ctx.page.get_by_test_id("orders-status").fill(str(data or ""))


@check("the-status-error-is-visible")
def _status_error_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("orders-status-error")).to_be_visible()
