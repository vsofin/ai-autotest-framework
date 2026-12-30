// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: customer | start: orders

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/order.view.neg";
import { actions as graphActions, checks as graphChecks } from "../pages/customer_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("order.view.neg", () => {
    test("order.view.neg.tc1: An order of another customer is denied", { tag: ["@order.view.neg","@SHOP-ORDER-02"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Order");
        await allure.label("story", "SHOP-ORDER-02");
        await allure.label("tc", "order.view.neg.tc1");
        enterCase("order.view.neg.tc1");
        const data = {
            segments: [
                {
                    name: "order.view.neg.tc1",
                    steps: [
                        {
                            text: "open an order of another customer",
                            data: null,
                            expects: [
                                {
                                    text: "the access denied message is visible",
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
