# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: admin | start: users

import allure

from e2e.pages.users_list_neg import actions as table_actions_0, checks as table_checks_0
from e2e.pages.admin_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_users_list_neg_tc1_a_blocked_user_is_not_in_the_list(page, admin):
    allure.dynamic.label('epic', "Admin")
    allure.dynamic.label('feature', "Users")
    allure.dynamic.label('story', "ADMIN-USERS-02")
    allure.dynamic.label('tc', "users.list.neg.tc1")
    allure.dynamic.tag("@users.list.neg")
    allure.dynamic.tag("@ADMIN-USERS-02")
    enter_case("users.list.neg.tc1")
    data = {
        'segments': [
            {
                'name': "users.list.neg.tc1",
                'steps': [
                    {
                        'text': "fill the user search field",
                        'data': "blocked@example.com",
                        'expects': [
                        ],
                    },
                    {
                        'text': "submit the user search",
                        'data': None,
                        'expects': [
                            {
                                'text': "the blocked user is not in the list",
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
