// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: admin | start: users

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/users.list.neg";
import { actions as graphActions, checks as graphChecks } from "../pages/admin_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("users.list.neg", () => {
    test("users.list.neg.tc1: A blocked user is not in the list", { tag: ["@users.list.neg","@ADMIN-USERS-02"] }, async ({ page, admin }) => {
        await allure.label("epic", "Admin");
        await allure.label("feature", "Users");
        await allure.label("story", "ADMIN-USERS-02");
        await allure.label("tc", "users.list.neg.tc1");
        enterCase("users.list.neg.tc1");
        const data = {
            segments: [
                {
                    name: "users.list.neg.tc1",
                    steps: [
                        {
                            text: "fill the user search field",
                            data: "blocked@example.com",
                            expects: [
                            ],
                        },
                        {
                            text: "submit the user search",
                            data: null,
                            expects: [
                                {
                                    text: "the blocked user is not in the list",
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
