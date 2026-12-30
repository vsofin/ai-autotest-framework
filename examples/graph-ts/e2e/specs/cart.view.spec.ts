// GENERATED from the test model. Do not edit: edit the model
// and run the generator (`generate`).

// State graph: shop | start: home

import { test } from "../fixtures";
import * as allure from "allure-js-commons";

import { actions as tableActions0, checks as tableChecks0 } from "../pages/cart.view";
import { actions as tableActions1, checks as tableChecks1 } from "../pages/checkout.pay";
import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";
import { runCase, runChain } from "ai-autotest-framework/step";
import { enterCase } from "ai-autotest-framework/runtime";
import { open } from "../page";
import { Data } from "ai-autotest-framework/runtime";

const actions = new Map([...graphActions, ...tableActions0, ...tableActions1]);
const checks = new Map([...graphChecks, ...tableChecks0, ...tableChecks1]);

test.describe("cart.view", () => {
    test("cart.view.tc1 → checkout.pay.tc1: Add a product to the cart → Pay for the order", { tag: ["@cart.view","@SHOP-CART-01","@SHOP-CHECKOUT-01","@smoke"] }, async ({ page, customer }) => {
        await allure.label("epic", "Shop");
        await allure.label("feature", "Cart");
        await allure.label("feature", "Checkout");
        await allure.label("story", "SHOP-CART-01");
        await allure.label("story", "SHOP-CHECKOUT-01");
        await allure.label("tc", "cart.view.tc1 → checkout.pay.tc1");
        enterCase("cart.view.tc1 → checkout.pay.tc1");
        const data = {
            segments: [
                {
                    name: "cart.view.tc1",
                    steps: [
                        {
                            text: "open the Cart section in the main menu",
                            id: "open-menu-cart",
                            data: null,
                            expects: [
                            ],
                        },
                        {
                            text: "add the first recommended product to the cart",
                            data: null,
                            expects: [
                                {
                                    text: "the cart shows the added product",
                                },
                            ],
                        },
                    ],
                    actions: new Map([...graphActions, ...tableActions0]),
                    checks: new Map([...graphChecks, ...tableChecks0]),
                },
                {
                    name: "checkout.pay.tc1",
                    steps: [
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
                    actions: new Map([...graphActions, ...tableActions1]),
                    checks: new Map([...graphChecks, ...tableChecks1]),
                },
            ],
        };
        await open(customer.page ?? customer, "/");
        try {
            await runChain(data, { actions, checks, page: customer.page ?? customer, basePage: page, customer, step: (name, body) => allure.step(name, body), attach: (name, content, options) => allure.attachment(name, content, options) });
        } catch (error) {
            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }
            throw error;
        }
    });

});
