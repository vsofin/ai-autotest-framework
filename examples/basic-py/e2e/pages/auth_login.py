"""Page Object for the sign-in screen."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("open-the-login-page")
def _open_login(ctx, data=None):
    ctx.page.goto("/login")


@action("fill-the-email-field")
def _fill_email(ctx, data=None):
    ctx.page.get_by_test_id("login-email").fill(str(data or ""))


@action("fill-the-password-field")
def _fill_password(ctx, data=None):
    ctx.page.get_by_test_id("login-password").fill(str(data or ""))


@action("click-the-sign-in-button")
def _click_submit(ctx, data=None):
    ctx.page.get_by_test_id("login-submit").click()


@check("the-dashboard-is-visible")
def _dashboard_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("dashboard")).to_be_visible()
