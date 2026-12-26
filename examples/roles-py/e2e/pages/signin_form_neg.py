"""Page Object таблицы signin.form.neg (граф guest, узел signin, отрицательная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("fill-the-email-field")
def _fill_the_email_field(ctx, data=None):
    ctx.page.get_by_test_id("signin-email").fill(str(data or ""))


@action("click-the-sign-in-button")
def _click_the_sign_in_button(ctx, data=None):
    ctx.page.get_by_test_id("signin-submit").click()


@check("the-password-error-is-visible")
def _password_error_is_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("signin-password-error")).to_be_visible()
