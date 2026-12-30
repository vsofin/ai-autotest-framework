// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: customer | start: orders

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/orders.list.neg";
import { actions as graphActions, checks as graphChecks } from "../pages/customer_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";
import { Data } from "ai-autotest-framework/runtime";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("orders.list.neg", () => {
    test("orders.list.neg.tc1: An unknown status shows an error", { tag: ["@orders.list.neg","@SHOP-ORDERS-02"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Orders");
        await allure.label("story", "SHOP-ORDERS-02");
        await allure.label("tc", "orders.list.neg.tc1");
        enterCase("orders.list.neg.tc1");
        const data = {
            segments: [
                {
                    name: "orders.list.neg.tc1",
                    steps: [
                        {
                            text: "select an unknown status",
                            data: Data.text(8),
                            expects: [
                                {
                                    text: "the status error is visible",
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
