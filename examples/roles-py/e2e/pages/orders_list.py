"""Page Object таблицы orders.list (граф customer, узел orders, положительная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("select-the-paid-status")
def _select_the_paid_status(ctx, data=None):
    ctx.page.get_by_test_id("orders-status").fill("paid")


@check("the-order-list-shows-the-paid-order")
def _order_list_shows_the_paid_order(ctx, data=None):
    expect(ctx.page.get_by_test_id("orders-list")).to_contain_text("Order 1")
