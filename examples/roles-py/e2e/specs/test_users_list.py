# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: admin | start: users

import allure

from e2e.pages.users_list import actions as table_actions_0, checks as table_checks_0
from e2e.pages.admin_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_users_list_tc1_search_the_users_by_email(page, admin):
    allure.dynamic.label('epic', "Admin")
    allure.dynamic.label('feature', "Users")
    allure.dynamic.label('story', "ADMIN-USERS-01")
    allure.dynamic.label('tc', "users.list.tc1")
    allure.dynamic.tag("@users.list")
    allure.dynamic.tag("@ADMIN-USERS-01")
    allure.dynamic.tag("@smoke")
    enter_case("users.list.tc1")
    data = {
        'segments': [
            {
                'name': "users.list.tc1",
                'steps': [
                    {
                        'text': "fill the user search field",
                        'data': "user@example.com",
                        'expects': [
                        ],
                    },
                    {
                        'text': "submit the user search",
                        'data': None,
                        'expects': [
                            {
                                'text': "the user list shows the found user",
                            },
                        ],
                    },
                ],
                'actions': {**graph_actions, **table_actions_0},
                'checks': {**graph_checks, **table_checks_0},
            },
        ],
    }
    open(page, "/admin/users")
    run_case({'steps': data['segments'][0]['steps']}, page=page, actions=data['segments'][0]['actions'], checks=data['segments'][0]['checks'], admin=admin)
