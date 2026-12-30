# GENERATED from the test model. Do not edit: edit the model
# and run the generator (`generate`).
# ruff: noqa
# State path: Login → Dashboard

import allure

from e2e.pages.auth_login import actions, checks
from ai_autotest_framework.runtime import run_case
from ai_autotest_framework.runtime import enter_case
from e2e.page import open

def test_tc1_successful_sign_in(page, guest):
    allure.dynamic.label('epic', "Authentication")
    allure.dynamic.label('feature', "Sign-in")
    allure.dynamic.label('story', "AUTH-LOGIN-01")
    allure.dynamic.label('tc', "auth.login.tc1")
    allure.dynamic.tag("@auth.login")
    allure.dynamic.tag("@AUTH-LOGIN-01")
    allure.dynamic.tag("@smoke")
    enter_case("auth.login.tc1")
    data = {
        'steps': [
            {
                'text': "open the login page",
                'data': None,
                'expects': [
                ],
            },
            {
                'text': "fill the email field",
                'data': "user@example.com",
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
                'text': "click the sign-in button",
                'data': None,
                'expects': [
                    {
                        'text': "the dashboard is visible",
                    },
                ],
            },
        ],
    }
    for url in ["/login", "/dashboard"]:
        open(page, url)
    run_case(data, page=page, actions=actions, checks=checks, guest=guest)
