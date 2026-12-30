// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: customer | start: orders

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/orders.list";
import { actions as tableActions1, checks as tableChecks1 } from "../pages/order.view";
import { actions as graphActions, checks as graphChecks } from "../pages/customer_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";

const actions = new Map([...graphActions, ...tableActions0, ...tableActions1]);
const checks = new Map([...graphChecks, ...tableChecks0, ...tableChecks1]);

test.describe("orders.list", () => {
    test("orders.list.tc1 → order.view.tc1: Filter the orders by status → Open the first order", { tag: ["@orders.list","@SHOP-ORDERS-01","@SHOP-ORDER-01","@smoke"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Orders");
        await allure.label("feature", "Order");
        await allure.label("story", "SHOP-ORDERS-01");
        await allure.label("story", "SHOP-ORDER-01");
        await allure.label("tc", "orders.list.tc1 → order.view.tc1");
        enterCase("orders.list.tc1 → order.view.tc1");
        const data = {
            segments: [
                {
                    name: "orders.list.tc1",
                    steps: [
                        {
                            text: "select the paid status",
                            data: null,
                            expects: [
                                {
                                    text: "the order list shows the paid order",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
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
                    actions: new Map([...graphActions, ...tableActions1]),
                    checks: new Map([...graphChecks, ...tableChecks1]),
                },
            ],
        };
        await open(customer.page ?? customer, "/orders");
        try {
            await runChain(data, { actions, checks, page: customer.page ?? customer, basePage: page, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
