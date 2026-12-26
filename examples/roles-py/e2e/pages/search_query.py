"""Page Object таблицы search.query (граф guest, узел search, положительная).

Таблица многоролевая (guest, customer) и явно привязана к графу guest.
"""

from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect

actions, checks, action, check = define_page()


@action("fill-the-search-field")
def _fill_the_search_field(ctx, data=None):
    ctx.page.get_by_test_id("search-query").fill(str(data or ""))


@action("submit-the-search")
def _submit_the_search(ctx, data=None):
    ctx.page.get_by_test_id("search-submit").click()


@check("the-search-results-show-the-found-product")
def _search_results_show_the_found_product(ctx, data=None):
    expect(ctx.page.get_by_test_id("search-results")).to_contain_text("Keyboard")
