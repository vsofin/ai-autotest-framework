"""Page Object таблицы order.view (граф customer, узел order, положительная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("open-the-first-order")
def _open_the_first_order(ctx, data=None):
    ctx.page.get_by_test_id("orders-order-link").first.click()


@check("the-order-number-is-visible")
def _order_number_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("order-number")).to_be_visible()


@check("the-order-total-is-visible")
def _order_total_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("order-total")).to_be_visible()
