"""Page Object таблицы signin.form (граф guest, узел signin, положительная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("fill-the-email-field")
def _fill_the_email_field(ctx, data=None):
    ctx.page.get_by_test_id("signin-email").fill(str(data or ""))


@action("fill-the-password-field")
def _fill_the_password_field(ctx, data=None):
    ctx.page.get_by_test_id("signin-password").fill(str(data or ""))


@action("click-the-sign-in-button")
def _click_the_sign_in_button(ctx, data=None):
    ctx.page.get_by_test_id("signin-submit").click()


@check("the-user-menu-is-visible")
def _user_menu_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("user-menu")).to_be_visible()
