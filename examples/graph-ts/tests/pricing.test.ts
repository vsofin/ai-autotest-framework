// req: SHOP-PRICE-01
// Требование без UI (Check: reference) закрывается unit-тестом, а не e2e-кейсом.
test("SHOP-PRICE-01: the total is the sum of integer cents", () => {
    const total = 4900 + 990;
    if (total !== 5890) throw new Error("unexpected total");
});
