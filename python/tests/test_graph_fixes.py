from __future__ import annotations

from pathlib import Path

from ai_autotest_framework.codegen import render_graph_spec
from ai_autotest_framework.coverage import analyze, read_pages
from ai_autotest_framework.graph import graph_page_id, route_keys_by_case
from ai_autotest_framework.keys import key_of
from ai_autotest_framework.runtime import run_chain
from ai_autotest_framework.text_model import load_text_model_dir

GRAPH = '\n'.join([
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
])


def _table(table_id: str, node: str, kind: str, cases: list[str]) -> str:
    return '\n'.join(['# table: ' + table_id, 'title: ' + table_id, 'node: ' + node, 'kind: ' + kind, 'role: user', '', *cases, ''])


DASH_POS = _table('dashboard.positive', 'dashboard', 'positive', [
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
])

DASH_NEG = _table('dashboard.negative', 'dashboard', 'negative', [
    '## tc1: Негатив [ADC-TEST-04]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-04]',
])

TARGET_POS = _table('target.positive', 'target', 'positive', [
    '## tc1: Цель [ADC-TEST-05]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-05]',
])

TARGET_NEG = _table('target.negative', 'target', 'negative', [
    '## tc1: Цель негатив [ADC-TEST-06]',
    '- открыть состояние',
    '  => состояние показано [ADC-TEST-06]',
])


def _write(tmp_path: Path) -> Path:
    (tmp_path / 'app.graph.md').write_text(GRAPH, encoding='utf-8')
    (tmp_path / 'a.model.md').write_text(DASH_POS, encoding='utf-8')
    (tmp_path / 'b.model.md').write_text(DASH_NEG, encoding='utf-8')
    (tmp_path / 'c.model.md').write_text(TARGET_POS, encoding='utf-8')
    (tmp_path / 'd.model.md').write_text(TARGET_NEG, encoding='utf-8')
    return tmp_path


def _config(dirpath: Path) -> dict:
    return {
        'projectName': 'test',
        'paths': {
            'root': str(dirpath),
            'e2eDir': str(dirpath),
            'requirementsDir': str(dirpath),
            'requirementsIndex': str(dirpath / 'index.md'),
            'specsDir': str(dirpath / 'specs'),
            'pagesDir': str(dirpath / 'pages'),
            'testIdScanDirs': [],
        },
        'roles': [{'sheet': 'User', 'reqRole': 'user', 'fixture': 'user'}],
        'runtime': {
            'openImport': {'from': 'e2e.page', 'fn': 'open'},
            'stepImport': 'ai_autotest_framework.runtime',
            'dataImport': 'ai_autotest_framework.runtime',
            'pageImport': 'ai_autotest_framework.runtime',
            'pagesImport': 'e2e.pages',
            'pageFixture': 'page',
            'baseFixtures': ['page'],
        },
    }


def test_file_level_start_node_can_show_the_menu(tmp_path):
    loaded = load_text_model_dir(str(_write(tmp_path)))
    assert loaded['problems'] == []
    routes = loaded['model']['graph'].get('routes') or {}
    assert routes.get('dashboard')
    assert routes.get('target')


def test_link_to_node_without_cases_keeps_the_source_case(tmp_path):
    loaded = load_text_model_dir(str(_write(tmp_path)))
    assert loaded['problems'] == []
    ids = [item['id'] for item in loaded['model'].get('executions', [])]
    assert 'dashboard.positive.tc3' in ids


def test_spec_imports_data_when_a_case_step_uses_a_generator(tmp_path):
    dirpath = _write(tmp_path)
    loaded = load_text_model_dir(str(dirpath))
    model = loaded['model']
    table = next(item for item in model['tables'] if item['id'] == 'dashboard.positive')
    executions = [item for item in model.get('executions', []) if item.get('table') == table['id']]
    spec = render_graph_spec(table, executions, model['graph'], model['tc'], _config(dirpath))
    assert 'Data.email()' in spec
    assert 'import Data' in spec


def test_every_chain_segment_has_its_own_page_maps(tmp_path):
    dirpath = _write(tmp_path)
    loaded = load_text_model_dir(str(dirpath))
    model = loaded['model']
    table = next(item for item in model['tables'] if item['id'] == 'dashboard.positive')
    executions = [item for item in model.get('executions', []) if item.get('table') == table['id']]
    spec = render_graph_spec(table, executions, model['graph'], model['tc'], _config(dirpath))
    assert "'actions': {**graph_actions, **table_actions_0}" in spec
    assert "'actions': {**graph_actions, **table_actions_1}" in spec


def test_run_chain_resolves_each_segment_against_its_own_maps():
    calls: list[str] = []
    actions = {'k': lambda ctx, data=None: calls.append('chain')}
    data = {
        'segments': [
            {
                'name': 's1',
                'steps': [{'text': 'k', 'expects': []}],
                'actions': {'k': lambda ctx, data=None: calls.append('first')},
            },
            {
                'name': 's2',
                'steps': [{'text': 'k', 'expects': []}],
                'actions': {'k': lambda ctx, data=None: calls.append('second')},
            },
        ],
    }
    run_chain(data, page=object(), actions=actions, checks={})
    assert calls == ['first', 'second']


def test_coverage_checks_the_graph_page_object(tmp_path):
    dirpath = _write(tmp_path)
    (dirpath / 'pages').mkdir(exist_ok=True)
    loaded = load_text_model_dir(str(dirpath))
    model = loaded['model']
    graph = model['graph']
    requirements = {'ADC-TEST-01': {'kind': 'UI', 'visibility': 'user'}}

    pages = read_pages(str(dirpath / 'pages'), model['tables'], graph_page_id(graph))
    assert graph_page_id(graph) in pages

    route = route_keys_by_case(model).get('dashboard.positive.tc1')
    assert route and route['actions']

    table_pages: dict[str, dict[str, set[str]]] = {}
    for item in model['tc']:
        entry = table_pages.setdefault(item['table'], {'action': set(), 'check': set()})
        for step in item.get('steps', []):
            entry['action'].add(key_of(step))
            for exp in step.get('expects', []):
                entry['check'].add(key_of(exp))

    report = analyze(requirements=requirements, model=model, pages=dict(table_pages), statuses=None)
    assert report['rows'][0]['automated'] is False

    with_stub_graph = dict(table_pages)
    with_stub_graph[graph_page_id(graph)] = {'action': set(), 'check': set()}
    report = analyze(requirements=requirements, model=model, pages=with_stub_graph, statuses=None)
    assert report['rows'][0]['automated'] is False

    with_graph = dict(table_pages)
    with_graph[graph_page_id(graph)] = {'action': set(route['actions']), 'check': set(route['checks'])}
    report = analyze(requirements=requirements, model=model, pages=with_graph, statuses=None)
    assert report['rows'][0]['automated'] is True
