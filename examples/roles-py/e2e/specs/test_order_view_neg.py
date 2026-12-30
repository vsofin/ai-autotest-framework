# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: customer | start: orders

import allure

from e2e.pages.order_view_neg import actions as table_actions_0, checks as table_checks_0
from e2e.pages.customer_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_order_view_neg_tc1_an_order_of_another_customer_is_denied(page, customer):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Order")
    allure.dynamic.label('story', "SHOP-ORDER-02")
    allure.dynamic.label('tc', "order.view.neg.tc1")
    allure.dynamic.tag("@order.view.neg")
    allure.dynamic.tag("@SHOP-ORDER-02")
    enter_case("order.view.neg.tc1")
    data = {
        'segments': [
            {
                'name': "order.view.neg.tc1",
                'steps': [
                    {
                        'text': "open an order of another customer",
                        'data': None,
                        'expects': [
                            {
                                'text': "the access denied message is visible",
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
