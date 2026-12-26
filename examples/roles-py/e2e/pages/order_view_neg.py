"""Page Object таблицы order.view.neg (граф customer, узел order, отрицательная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("open-an-order-of-another-customer")
def _open_an_order_of_another_customer(ctx, data=None):
    ctx.page.goto("/orders/other-customer-order")


@check("the-access-denied-message-is-visible")
def _access_denied_message_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("order-access-denied")).to_be_visible()
