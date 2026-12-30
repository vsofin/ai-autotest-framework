# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: customer | start: orders

import allure

from e2e.pages.order_view import actions as table_actions_0, checks as table_checks_0
from e2e.pages.customer_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_order_view_tc1_open_the_first_order(page, customer):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Order")
    allure.dynamic.label('story', "SHOP-ORDER-01")
    allure.dynamic.label('tc', "order.view.tc1")
    allure.dynamic.tag("@order.view")
    allure.dynamic.tag("@SHOP-ORDER-01")
    allure.dynamic.tag("@smoke")
    enter_case("order.view.tc1")
    data = {
        'segments': [
            {
                'name': "order.view.tc1",
                'steps': [
                    {
                        'text': "open the first order",
                        'data': None,
                        'expects': [
                            {
                                'text': "the order number is visible",
                            },
                            {
                                'text': "the order total is visible",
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
