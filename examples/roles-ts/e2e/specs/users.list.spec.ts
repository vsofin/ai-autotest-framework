// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: admin | start: users

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/users.list";
import { actions as graphActions, checks as graphChecks } from "../pages/admin_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("users.list", () => {
    test("users.list.tc1: Search the users by email", { tag: ["@users.list","@ADMIN-USERS-01","@smoke"] }, async ({ page, admin }) => {
        await allure.label("epic", "Admin");
        await allure.label("feature", "Users");
        await allure.label("story", "ADMIN-USERS-01");
        await allure.label("tc", "users.list.tc1");
        enterCase("users.list.tc1");
        const data = {
            segments: [
                {
                    name: "users.list.tc1",
                    steps: [
                        {
                            text: "fill the user search field",
                            data: "user@example.com",
                            expects: [
                            ],
                        },
                        {
                            text: "submit the user search",
                            data: null,
                            expects: [
                                {
                                    text: "the user list shows the found user",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
            ],
        };
        await open(admin.page ?? admin, "/admin/users");
        try {
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: admin.page ?? admin, basePage: page, admin, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
