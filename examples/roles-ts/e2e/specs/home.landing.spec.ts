// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: guest | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/home.landing";
import { actions as graphActions, checks as graphChecks } from "../pages/guest_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("home.landing", () => {
    test("home.landing.tc1: The home page shows the sign in link", { tag: ["@home.landing","@SHOP-HOME-01","@smoke"] }, async ({ page, guest }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Home");
        await allure.label("story", "SHOP-HOME-01");
        await allure.label("tc", "home.landing.tc1");
        enterCase("home.landing.tc1");
        const data = {
            segments: [
                {
                    name: "home.landing.tc1",
                    steps: [
                        {
                            text: "open the home page",
                            data: null,
                            expects: [
                                {
                                    text: "the home title is visible",
                                },
                                {
                                    text: "the sign in menu item is visible",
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
