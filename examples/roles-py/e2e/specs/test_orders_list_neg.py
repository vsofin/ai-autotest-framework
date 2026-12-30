# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: customer | start: orders

import allure

from e2e.pages.orders_list_neg import actions as table_actions_0, checks as table_checks_0
from e2e.pages.customer_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open
from ai_autotest_framework.runtime import Data

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_orders_list_neg_tc1_an_unknown_status_shows_an_error(page, customer):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Orders")
    allure.dynamic.label('story', "SHOP-ORDERS-02")
    allure.dynamic.label('tc', "orders.list.neg.tc1")
    allure.dynamic.tag("@orders.list.neg")
    allure.dynamic.tag("@SHOP-ORDERS-02")
    enter_case("orders.list.neg.tc1")
    data = {
        'segments': [
            {
                'name': "orders.list.neg.tc1",
                'steps': [
                    {
                        'text': "select an unknown status",
                        'data': Data.text(8),
                        'expects': [
                            {
                                'text': "the status error is visible",
                            },
                        ],
                    },
                ],
                'actions': {**graph_actions, **table_actions_0},
                'checks': {**graph_checks, **table_checks_0},
            },
        ],
    }
    open(page, "/orders")
    run_case({'steps': data['segments'][0]['steps']}, page=page, actions=data['segments'][0]['actions'], checks=data['segments'][0]['checks'], customer=customer)
