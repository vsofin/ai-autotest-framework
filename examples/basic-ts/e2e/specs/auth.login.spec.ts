// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State path: Login → Dashboard

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions, checks } from "../pages/auth.login";
import { runCase } from "../step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

test.describe("auth.login", () => {
    test("tc1: Successful sign-in", { tag: ["@auth.login","@AUTH-LOGIN-01","@smoke"] }, async ({ page, guest }) => {
        await allure.label("epic", "Authentication");
        await allure.label("feature", "Sign-in");
        await allure.label("story", "AUTH-LOGIN-01");
        await allure.label("tc", "auth.login.tc1");
        enterCase("auth.login.tc1");
        const data = {
            steps: [
                {
                    text: "open the login page",
                    data: null,
                    expects: [
                    ],
                },
                {
                    text: "fill the email field",
                    data: "user@example.com",
                    expects: [
                    ],
                },
                {
                    text: "fill the password field",
                    data: "secret",
                    expects: [
                    ],
                },
                {
                    text: "click the sign-in button",
                    data: null,
                    expects: [
                        {
                            text: "the dashboard is visible",
                        },
                    ],
                },
            ],
        };
        for (const url of ["/login","/dashboard"]) {
            await open(guest.page ?? guest, url);
        }
        try {
            await runCase(data, { actions, checks, page: guest.page ?? guest, basePage: page, guest, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
