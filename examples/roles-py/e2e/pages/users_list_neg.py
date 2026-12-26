"""Page Object таблицы users.list.neg (граф admin, узел users, отрицательная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("fill-the-user-search-field")
def _fill_the_user_search_field(ctx, data=None):
    ctx.page.get_by_test_id("users-search").fill(str(data or ""))


@action("submit-the-user-search")
def _submit_the_user_search(ctx, data=None):
    ctx.page.get_by_test_id("users-search-submit").click()


@check("the-blocked-user-is-not-in-the-list")
def _blocked_user_is_not_in_the_list(ctx, data=None):
    expect(ctx.page.get_by_test_id("users-blocked-row")).to_be_hidden()
