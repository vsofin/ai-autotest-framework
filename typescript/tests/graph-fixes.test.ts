import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { analyze as analyzeCoverage, readPages } from '../src/coverage.js';
import { renderGraphSpec } from '../src/codegen.js';
import { graphPageId, routeKeysByCase } from '../src/graph.js';
import { keyOf } from '../src/keys.js';
import { runChain } from '../src/step.js';
import { loadTextModelDir } from '../src/text-model.js';
import type { ProjectConfig } from '../src/types.js';

const GRAPH = [
    '# graph: app',
    'start: root',
    '',
    '## node: root',
    'title: Root',
    'url: /',
    '',
    '## node: dashboard',
    'title: Dashboard',
    'url: /dashboard',
    'menu: Dashboard',
    '',
    '## node: target',
    'title: Target',
    'url: /target',
    'menu: Target',
    '',
    '## node: void',
    'title: Void',
    'url: /void',
    'menu: Void',
    '',
].join('\n');

function table(id: string, node: string, kind: string, cases: string[]): string {
    return ['# table: ' + id, 'title: ' + id, 'node: ' + node, 'kind: ' + kind, 'role: user', '', ...cases, ''].join('\n');
}

const DASH_POS = table('dashboard.positive', 'dashboard', 'positive', [
    '## tc1: Ввод почты [ADC-TEST-01]',
    '- ввести почту | Data.email()',
    '  => почта видна [ADC-TEST-01]',
    '',
    '## tc2: Цепочка [ADC-TEST-02]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-02]',
    '  -> link: target | target.positive.tc1',
    '',
    '## tc3: Ссылка в пустоту [ADC-TEST-03]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-03]',
    '  -> link: void',
]);

const DASH_NEG = table('dashboard.negative', 'dashboard', 'negative', [
    '## tc1: Негатив [ADC-TEST-04]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-04]',
]);

const TARGET_POS = table('target.positive', 'target', 'positive', [
    '## tc1: Цель [ADC-TEST-05]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-05]',
]);

const TARGET_NEG = table('target.negative', 'target', 'negative', [
    '## tc1: Цель негатив [ADC-TEST-06]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-06]',
]);

function writeModel(): string {
    const dir = mkdtempSync(join(tmpdir(), 'atf-graph-fixes-'));
    writeFileSync(join(dir, 'app.graph.md'), GRAPH);
    writeFileSync(join(dir, 'a.model.md'), DASH_POS);
    writeFileSync(join(dir, 'b.model.md'), DASH_NEG);
    writeFileSync(join(dir, 'c.model.md'), TARGET_POS);
    writeFileSync(join(dir, 'd.model.md'), TARGET_NEG);
    return dir;
}

function makeConfig(dir: string, loaded: ReturnType<typeof loadTextModelDir>): ProjectConfig {
    return {
        projectName: 'test',
        paths: {
            root: dir,
            e2eDir: dir,
            requirementsDir: dir,
            requirementsIndex: join(dir, 'index.md'),
            specsDir: join(dir, 'specs'),
            pagesDir: join(dir, 'pages'),
            testIdScanDirs: [],
        },
        roles: [{ sheet: 'User', reqRole: 'user', fixture: 'user' }],
        runtime: {
            fixturesImport: 'fixtures',
            openImport: { from: 'page', fn: 'open' },
            stepImport: 'runtime',
            dataImport: 'runtime',
            pageImport: 'runtime',
            baseFixtures: ['page'],
            pagesImport: 'pages',
        },
        modelSource: { kind: 'text', load: () => loaded },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    } as unknown as ProjectConfig;
}

test('a file-level start node can show the menu', () => {
    const loaded = loadTextModelDir(writeModel());
    assert.deepEqual(loaded.problems, []);
    const graph = loaded.model.graph!;
    assert.ok((graph.routes?.['dashboard'] ?? []).length > 0);
    assert.ok((graph.routes?.['target'] ?? []).length > 0);
});

test('a link to a node without cases keeps the source case', () => {
    const loaded = loadTextModelDir(writeModel());
    assert.deepEqual(loaded.problems, []);
    const ids = (loaded.model.executions ?? []).map((item) => item.id);
    assert.ok(ids.includes('dashboard.positive.tc3'));
});

test('a graph spec imports Data when a case step uses a generator', () => {
    const dir = writeModel();
    const loaded = loadTextModelDir(dir);
    const config = makeConfig(dir, loaded);
    const target = loaded.model.tables.find((item) => item.id === 'dashboard.positive')!;
    const spec = renderGraphSpec(
        target,
        (loaded.model.executions ?? []).filter((item) => item.table === target.id),
        loaded.model.graph!,
        loaded.model.tc,
        config,
    );
    assert.ok(spec.includes('Data.email()'));
    assert.ok(spec.includes('import { Data } from'));
});

test('every chain segment resolves its steps against its own table Page Object', () => {
    const dir = writeModel();
    const loaded = loadTextModelDir(dir);
    const config = makeConfig(dir, loaded);
    const target = loaded.model.tables.find((item) => item.id === 'dashboard.positive')!;
    const spec = renderGraphSpec(
        target,
        (loaded.model.executions ?? []).filter((item) => item.table === target.id),
        loaded.model.graph!,
        loaded.model.tc,
        config,
    );
    assert.ok(spec.includes('actions: new Map([...graphActions, ...tableActions0])'));
    assert.ok(spec.includes('actions: new Map([...graphActions, ...tableActions1])'));
});

test('runChain resolves each segment against its own maps', async () => {
    const calls: string[] = [];
    const actions = new Map<string, any>([['k', async () => { calls.push('chain'); }]]);
    const checks = new Map<string, any>();
    await runChain(
        {
            segments: [
                {
                    name: 's1',
                    steps: [{ text: 'k', expects: [] }],
                    actions: new Map<string, any>([['k', async () => { calls.push('first'); }]]),
                },
                {
                    name: 's2',
                    steps: [{ text: 'k', expects: [] }],
                    actions: new Map<string, any>([['k', async () => { calls.push('second'); }]]),
                },
            ],
        },
        { actions, checks, page: {} as any },
    );
    assert.deepEqual(calls, ['first', 'second']);
});

test('coverage checks the graph Page Object before it calls a case automated', () => {
    const dir = writeModel();
    const loaded = loadTextModelDir(dir);
    const config = makeConfig(dir, loaded);
    const graph = loaded.model.graph!;
    const requirements = new Map<string, any>([['ADC-TEST-01', { kind: 'UI', visibility: 'user' }]]);

    const pages = readPages(config.paths.pagesDir, loaded.model.tables, graphPageId(graph));
    assert.ok(pages.has(graphPageId(graph)));

    const route = routeKeysByCase(loaded.model).get('dashboard.positive.tc1');
    assert.ok(route && route.actions.length > 0);

    const tablePages = new Map<string, { action: Set<string>; check: Set<string> }>();
    for (const item of loaded.model.tc) {
        const entry = tablePages.get(item.table) ?? { action: new Set<string>(), check: new Set<string>() };
        for (const step of item.steps) {
            entry.action.add(keyOf(step));
            for (const exp of step.expects) entry.check.add(keyOf(exp));
        }
        tablePages.set(item.table, entry);
    }

    const withoutGraph = analyzeCoverage({ requirements, model: loaded.model, pages: new Map(tablePages), statuses: null });
    assert.equal(withoutGraph.rows[0].automated, false);

    const withStubGraph = new Map(tablePages);
    withStubGraph.set(graphPageId(graph), { action: new Set<string>(), check: new Set<string>() });
    const stubReport = analyzeCoverage({ requirements, model: loaded.model, pages: withStubGraph, statuses: null });
    assert.equal(stubReport.rows[0].automated, false);

    const withGraph = new Map(tablePages);
    withGraph.set(graphPageId(graph), { action: new Set(route!.actions), check: new Set(route!.checks) });
    const okReport = analyzeCoverage({ requirements, model: loaded.model, pages: withGraph, statuses: null });
    assert.equal(okReport.rows[0].automated, true);
});
