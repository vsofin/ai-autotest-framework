# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: guest | start: home

import allure

from e2e.pages.home_landing import actions as table_actions_0, checks as table_checks_0
from e2e.pages.guest_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_home_landing_tc1_the_home_page_shows_the_sign_in_link(page, guest):
    allure.dynamic.label('epic', "Shop")
    allure.dynamic.label('feature', "Home")
    allure.dynamic.label('story', "SHOP-HOME-01")
    allure.dynamic.label('tc', "home.landing.tc1")
    allure.dynamic.tag("@home.landing")
    allure.dynamic.tag("@SHOP-HOME-01")
    allure.dynamic.tag("@smoke")
    enter_case("home.landing.tc1")
    data = {
        'segments': [
            {
                'name': "home.landing.tc1",
                'steps': [
                    {
                        'text': "open the home page",
                        'data': None,
                        'expects': [
                            {
                                'text': "the home title is visible",
                            },
                            {
                                'text': "the sign in menu item is visible",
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
    run_case({'steps': data['segments'][0]['steps']}, page=page, actions=data['segments'][0]['actions'], checks=data['segments'][0]['checks'], guest=guest)
