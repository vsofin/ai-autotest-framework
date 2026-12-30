# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: guest | start: home

import allure

from e2e.pages.search_query import actions as table_actions_0, checks as table_checks_0
from e2e.pages.guest_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_search_query_tc1_search_by_a_product_name_for_guest(page, guest, customer):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Search")
    allure.dynamic.label('story', "SHOP-SEARCH-01")
    allure.dynamic.label('tc', "search.query.tc1 [guest]")
    allure.dynamic.tag("@search.query")
    allure.dynamic.tag("@SHOP-SEARCH-01")
    allure.dynamic.tag("@smoke")
    enter_case("search.query.tc1 [guest]")
    data = {
        'segments': [
            {
                'name': "search.query.tc1",
                'steps': [
                    {
                        'text': "open the Search section in the main menu",
                        'id': "open-menu-search",
                        'data': None,
                        'expects': [
                        ],
                    },
                    {
                        'text': "fill the search field",
                        'data': "Keyboard",
                        'expects': [
                        ],
                    },
                    {
                        'text': "submit the search",
                        'data': None,
                        'expects': [
                            {
                                'text': "the search results show the found product",
                            },
                        ],
                    },
                ],
                'actions': {**graph_actions, **table_actions_0},
                'checks': {**graph_checks, **table_checks_0},
            },
        ],
    }
    open(page, "/")
    run_case({'steps': data['segments'][0]['steps']}, page=page, actions=data['segments'][0]['actions'], checks=data['segments'][0]['checks'], guest=guest, customer=customer)

def test_search_query_tc1_search_by_a_product_name_for_customer(page, guest, customer):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Search")
    allure.dynamic.label('story', "SHOP-SEARCH-01")
    allure.dynamic.label('tc', "search.query.tc1 [customer]")
    allure.dynamic.tag("@search.query")
    allure.dynamic.tag("@SHOP-SEARCH-01")
    allure.dynamic.tag("@smoke")
    enter_case("search.query.tc1 [customer]")
    data = {
        'segments': [
            {
                'name': "search.query.tc1",
                'steps': [
                    {
                        'text': "open the Search section in the main menu",
                        'id': "open-menu-search",
                        'data': None,
                        'expects': [
                        ],
                    },
                    {
                        'text': "fill the search field",
                        'data': "Keyboard",
                        'expects': [
                        ],
                    },
                    {
                        'text': "submit the search",
                        'data': None,
                        'expects': [
                            {
                                'text': "the search results show the found product",
                            },
                        ],
                    },
                ],
                'actions': {**graph_actions, **table_actions_0},
                'checks': {**graph_checks, **table_checks_0},
            },
        ],
    }
    open(page, "/")
    run_case({'steps': data['segments'][0]['steps']}, page=page, actions=data['segments'][0]['actions'], checks=data['segments'][0]['checks'], guest=guest, customer=customer)
