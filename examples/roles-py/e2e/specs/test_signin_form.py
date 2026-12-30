# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State graph: guest | start: home

import allure

from e2e.pages.signin_form import actions as table_actions_0, checks as table_checks_0
from e2e.pages.guest_graph import actions as graph_actions, checks as graph_checks
from ai_autotest_framework.runtime import run_case, run_chain
from ai_autotest_framework.runtime import enter_case
from e2e.page import open
from ai_autotest_framework.runtime import Data

actions = {**graph_actions, **table_actions_0}
checks = {**graph_checks, **table_checks_0}


def test_signin_form_tc1_sign_in_with_an_email_and_a_password(page, guest):
    allure.dynamic.label('epic', "Auth")
    allure.dynamic.label('feature', "Sign-in")
    allure.dynamic.label('story', "AUTH-SIGNIN-01")
    allure.dynamic.label('tc', "signin.form.tc1")
    allure.dynamic.tag("@signin.form")
    allure.dynamic.tag("@AUTH-SIGNIN-01")
    allure.dynamic.tag("@smoke")
    enter_case("signin.form.tc1")
    data = {
        'segments': [
            {
                'name': "signin.form.tc1",
                'steps': [
                    {
                        'text': "open the Sign in section in the main menu",
                        'id': "open-menu-signin",
                        'data': None,
                        'expects': [
                        ],
                    },
                    {
                        'text': "fill the email field",
                        'data': Data.email(),
                        'expects': [
                        ],
                    },
                    {
                        'text': "fill the password field",
                        'data': "secret",
                        'expects': [
                        ],
                    },
                    {
                        'text': "click the sign in button",
                        'data': None,
                        'expects': [
                            {
                                'text': "the user menu is visible",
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
