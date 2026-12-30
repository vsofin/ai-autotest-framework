// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: customer | start: orders

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/order.view";
import { actions as graphActions, checks as graphChecks } from "../pages/customer_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("order.view", () => {
    test("order.view.tc1: Open the first order", { tag: ["@order.view","@SHOP-ORDER-01","@smoke"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Order");
        await allure.label("story", "SHOP-ORDER-01");
        await allure.label("tc", "order.view.tc1");
        enterCase("order.view.tc1");
        const data = {
            segments: [
                {
                    name: "order.view.tc1",
                    steps: [
                        {
                            text: "open the first order",
                            data: null,
                            expects: [
                                {
                                    text: "the order number is visible",
                                },
                                {
                                    text: "the order total is visible",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
            ],
        };
        await open(customer.page ?? customer, "/orders");
        try {
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: customer.page ?? customer, basePage: page, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
