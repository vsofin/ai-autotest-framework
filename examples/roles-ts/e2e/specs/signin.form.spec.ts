// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: guest | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/signin.form";
import { actions as graphActions, checks as graphChecks } from "../pages/guest_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";
import { Data } from "ai-autotest-framework/runtime";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("signin.form", () => {
    test("signin.form.tc1: Sign in with an email and a password", { tag: ["@signin.form","@AUTH-SIGNIN-01","@smoke"] }, async ({ page, guest }) => {
        await allure.label("epic", "Auth");
        await allure.label("feature", "Sign-in");
        await allure.label("story", "AUTH-SIGNIN-01");
        await allure.label("tc", "signin.form.tc1");
        enterCase("signin.form.tc1");
        const data = {
            segments: [
                {
                    name: "signin.form.tc1",
                    steps: [
                        {
                            text: "open the Sign in section in the main menu",
                            id: "open-menu-signin",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "fill the email field",
                            data: Data.email(),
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
                            text: "click the sign in button",
                            data: null,
                            expects: [
                                {
                                    text: "the user menu is visible",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
            ],
        };
        await open(guest.page ?? guest, "/");
        try {
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: guest.page ?? guest, basePage: page, guest, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
