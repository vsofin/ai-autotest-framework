// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: shop | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/checkout.pay";
import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";
import { Data } from "ai-autotest-framework/runtime";

const actions = new Map([...graphActions, ...tableActions0]);
const checks = new Map([...graphChecks, ...tableChecks0]);

test.describe("checkout.pay", () => {
    test("checkout.pay.tc1: Pay for the order", { tag: ["@checkout.pay","@SHOP-CHECKOUT-01","@smoke"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Checkout");
        await allure.label("story", "SHOP-CHECKOUT-01");
        await allure.label("tc", "checkout.pay.tc1");
        enterCase("checkout.pay.tc1");
        const data = {
            segments: [
                {
                    name: "checkout.pay.tc1",
                    steps: [
                        {
                            text: "open the Cart section in the main menu",
                            id: "open-menu-cart",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "proceed to checkout",
                            data: null,
                            expects: [
                                {
                                    text: "the checkout summary is visible",
                                },
                            ],
                        },
                        {
                            text: "check that the cart is not empty",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "pay with a test card",
                            data: Data.env("card", "4242 4242 4242 4242"),
                            expects: [
                                {
                                    text: "the order confirmation is visible",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
            ],
        };
        await open(customer.page ?? customer, "/");
        try {
            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: customer.page ?? customer, basePage: page, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
