// Модель как данные: программный API вместо CLI.
// Показывает, как устроены ролевые графы изнутри: model.graphs, вычисленный
// table.graph, явный graphDeclared и graphPageForCase для каждого кейса.
//
// Запуск из корня репозитория (нужен собранный dist):
//   node examples/roles-ts/inspect.mjs

import { fileURLToPath } from "node:url";

import { graphPageForCase, loadConfig, loadModel } from "ai-autotest-framework";

const config = await loadConfig(fileURLToPath(new URL("./atf.config.mjs", import.meta.url)));
const { model, problems } = loadModel(config);
if (problems.length) {
    console.error("Model problems:", problems);
    process.exit(1);
}

const pad = (value, width) => String(value).padEnd(width);

console.log("Графы модели:");
for (const graph of model.graphs ?? []) {
    console.log(
        `  ${graph.id}: start=${graph.start}, роли=[${(graph.roles ?? []).join(", ")}], ` +
            `узлов=${graph.nodes.length}, рёбер=${graph.edges.length}`,
    );
}
console.log(`Поле model.graph (обратная совместимость 0.3.0): ${model.graph ? model.graph.id : "нет"}`);

console.log("");
console.log(`${pad("таблица", 18)}${pad("graph", 10)}${pad("graphDeclared", 15)}${pad("node", 8)}route`);
for (const table of model.tables) {
    console.log(
        `${pad(table.id, 18)}${pad(table.graph ?? "-", 10)}${pad(table.graphDeclared ?? "-", 15)}` +
            `${pad(table.node ?? "-", 8)}${table.route ?? "-"}`,
    );
}

console.log("");
console.log(`${pad("кейс", 20)}${pad("роль", 10)}${pad("граф", 10)}${pad("Page Object", 16)}маршрут`);
for (const item of model.tc) {
    const ref = graphPageForCase(model, item.id);
    const executions = (model.executions ?? []).filter((entry) => entry.sourceCase === item.id);
    // Role matrix: a multi-role case has one execution per role.
    for (const execution of executions.length ? executions : [null]) {
        const segment = execution?.segments[0];
        const nodes = [...(segment?.routeNodes ?? []), segment?.node].filter(Boolean);
        const route = [...new Set(nodes)].join(" → ") || "-";
        console.log(
            `${pad(item.id, 20)}${pad(execution?.role ?? "-", 10)}${pad(ref.graphId ?? "-", 10)}${pad(ref.pageId ?? "-", 16)}${route}`,
        );
    }
}
