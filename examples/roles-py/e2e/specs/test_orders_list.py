# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: customer | start: orders

import allure

from e2e.pages.orders_list import actions as table_actions_0, checks as table_checks_0
from e2e.pages.order_view import actions as table_actions_1, checks as table_checks_1
from e2e.pages.customer_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0, **table_actions_1}
checks = {**graph_checks, **table_checks_0, **table_checks_1}


def test_orders_list_tc1_filter_the_orders_by_status___then_order_view_tc1(page, customer, subtests):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Orders")
    allure.dynamic.label('feature', "Order")
    allure.dynamic.label('story', "SHOP-ORDERS-01")
    allure.dynamic.label('story', "SHOP-ORDER-01")
    allure.dynamic.label('tc', "orders.list.tc1 → order.view.tc1")
    allure.dynamic.tag("@orders.list")
    allure.dynamic.tag("@SHOP-ORDERS-01")
    allure.dynamic.tag("@SHOP-ORDER-01")
    allure.dynamic.tag("@smoke")
    enter_case("orders.list.tc1 → order.view.tc1")
    data = {
        'segments': [
            {
                'name': "orders.list.tc1",
                'steps': [
                    {
                        'text': "select the paid status",
                        'data': None,
                        'expects': [
                            {
                                'text': "the order list shows the paid order",
                            },
                        ],
                    },
                ],
                'actions': {**graph_actions, **table_actions_0},
                'checks': {**graph_checks, **table_checks_0},
            },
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
                'actions': {**graph_actions, **table_actions_1},
                'checks': {**graph_checks, **table_checks_1},
            },
        ],
    }
    open(page, "/orders")
    run_chain(data, page=page, actions=actions, checks=checks, customer=customer, subtests=subtests)
