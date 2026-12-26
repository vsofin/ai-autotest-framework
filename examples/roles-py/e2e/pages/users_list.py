"""Page Object таблицы users.list (граф admin, узел users, положительная)."""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("fill-the-user-search-field")
def _fill_the_user_search_field(ctx, data=None):
    ctx.page.get_by_test_id("users-search").fill(str(data or ""))


@action("submit-the-user-search")
def _submit_the_user_search(ctx, data=None):
    ctx.page.get_by_test_id("users-search-submit").click()


@check("the-user-list-shows-the-found-user")
def _user_list_shows_the_found_user(ctx, data=None):
    expect(ctx.page.get_by_test_id("users-list")).to_contain_text("user@example.com")
