"""AI Autotest Framework — universal (TypeScript and Python) E2E test toolkit.

Python projects import configuration helpers and runtime helpers from this
package:

    from ai_autotest_framework import define_config, create_text_model_source
    from ai_autotest_framework.runtime import Data, define_page, run_case
"""

from __future__ import annotations

from .app_source import (
    extract_file_router_routes,
    extract_test_ids,
    extract_test_ids_from_dirs,
    normalize_route,
    scan_requirement_refs,
    scan_unit_requirement_refs,
)
from .baseline import check_ratchet, read_baseline, update_baseline
from .nested import NestedTable, click_js, compact_text, norm_text, pick_option
from .cli_options import option_flag, option_string, parse_cli_options
from .code_lint import analyze_code, code_lint_command, format_findings
from .codegen import (
    declared_page_keys,
    expected_graph_keys,
    expected_table_keys,
    render_graph_page_stub,
    render_graph_spec,
    render_page_stub,
    render_spec,
    verify_generated_files,
    write_generated_files,
)
from .completeness import (
    analyze_completeness,
    build_completeness_manifest,
    collect_completeness,
    completeness_command,
    extract_obligations,
    format_markdown_report,
    render_completeness_manifest,
    test_id_gate_problems,
)
from .completeness import (
    format_summary as format_completeness_summary,
)
from .config import (
    CONFIG_NAMES,
    define_config,
    find_config_file,
    load_config,
    model_options,
    resolve_paths,
    validate_config,
)
from .coverage import (
    analyze as analyze_coverage,
)
from .coverage import (
    collect as collect_coverage,
)
from .coverage import (
    coverage_command,
    implemented_keys,
    is_automated,
    next_requirement,
    read_model_json,
    read_pages,
)
from .coverage import (
    describe_requirement as describe_coverage,
)
from .coverage import (
    format_table as format_coverage_table,
)
from .data import GENERATORS, Data, StateRef, create_data
from .graph import (
    case_states,
    graph_for_table,
    graph_page_for_case,
    model_graphs,
    parse_graph_file,
    route_keys_by_case,
)
from .keys import is_redundant_id, key_of, resolve_keys, slug, transliterate
from .manifest import build_requirements_manifest, manifest_command, write_requirements_manifest
from .model_view import (
    diff_models,
    format_diff,
    format_summary,
    load_model,
    model_text,
    read_page_text,
    write_model_json,
)
from .optimal import (
    OPTIMAL_VERSION,
    analyze_optimal,
    case_elements,
    format_optimal,
    format_optimal_report,
    optimal_command,
)
from .optimal import (
    describe_requirement as describe_optimal,
)
from .page_ast import (
    analyze_page_object,
    extract_used_test_ids,
    page_file_stem,
    read_page_module_text,
    walk_files,
)
from .page_ast import (
    declared_page_keys as python_declared_page_keys,
)
from .requirements import (
    REQUIREMENT_CODE,
    check_retired_codes,
    epic_of,
    extract_tech_notes,
    feature_of,
    parse_requirement_code,
    read_deferred,
    read_epic_catalog,
    read_requirement_documents,
    read_requirements,
    read_retired,
)
from .results import (
    build_results_manifest,
    check_results_manifest,
    read_allure_cases,
    read_allure_results,
    read_git_info,
    results_command,
    write_results_manifest,
)
from .runner import analyze_core_optimal, run_core_check
from .runtime import resolve_data
from .testid_gate import (
    MIN_REASON,
    empty_policy,
    evaluate_test_id_policy,
    read_test_id_policy,
    refresh_legacy,
    write_test_id_policy,
)
from .fixes import fix_standalone_targets
from .text import diff_line, normalize_eol, same_generated_text, same_text
from .text_model import (
    create_text_model_source,
    format_text_model_table,
    is_data_call,
    load_text_model_dir,
    parse_text_model_file,
)
from .traceability import (
    build_traceability,
    collect_traceability,
    read_run_results,
    traceability_command,
)
from .traceability import (
    render as render_traceability,
)
from .utr_lint import collect_markdown_files, format_finding, lint_file, lint_paths, lint_text, utr_lint_command
from .utr_obligations import (
    cases_corpus,
    cases_corpus_for_req,
    evaluate_obligations,
    obligation_element_key,
    obligation_signal,
)
from .utr_obligations import (
    extract_obligations as extract_utr_obligations,
)

try:
    from importlib.metadata import version as _metadata_version

    __version__ = _metadata_version("ai-autotest-framework")
except Exception:  # source checkout without installed metadata
    __version__ = "0.8.0"

__all__ = [
    "NestedTable",
    "click_js",
    "compact_text",
    "norm_text",
    "pick_option",
    "CONFIG_NAMES",
    "Data",
    "GENERATORS",
    "MIN_REASON",
    "OPTIMAL_VERSION",
    "REQUIREMENT_CODE",
    "StateRef",
    "__version__",
    "analyze_completeness",
    "analyze_code",
    "analyze_core_optimal",
    "analyze_coverage",
    "analyze_optimal",
    "analyze_page_object",
    "build_completeness_manifest",
    "build_requirements_manifest",
    "build_results_manifest",
    "build_traceability",
    "case_elements",
    "case_states",
    "cases_corpus",
    "cases_corpus_for_req",
    "check_ratchet",
    "check_results_manifest",
    "check_retired_codes",
    "collect_completeness",
    "collect_coverage",
    "collect_markdown_files",
    "code_lint_command",
    "collect_traceability",
    "completeness_command",
    "coverage_command",
    "create_data",
    "create_text_model_source",
    "declared_page_keys",
    "define_config",
    "describe_coverage",
    "describe_optimal",
    "diff_line",
    "diff_models",
    "empty_policy",
    "epic_of",
    "evaluate_obligations",
    "evaluate_test_id_policy",
    "expected_table_keys",
    "extract_file_router_routes",
    "extract_obligations",
    "extract_tech_notes",
    "extract_test_ids",
    "extract_test_ids_from_dirs",
    "extract_used_test_ids",
    "extract_utr_obligations",
    "feature_of",
    "find_config_file",
    "format_completeness_summary",
    "format_coverage_table",
    "format_diff",
    "format_findings",
    "format_finding",
    "format_markdown_report",
    "format_optimal",
    "format_optimal_report",
    "format_summary",
    "format_text_model_table",
    "implemented_keys",
    "is_automated",
    "is_data_call",
    "is_redundant_id",
    "key_of",
    "lint_file",
    "lint_paths",
    "lint_text",
    "load_config",
    "load_model",
    "model_options",
    "load_text_model_dir",
    "manifest_command",
    "model_text",
    "next_requirement",
    "normalize_eol",
    "normalize_route",
    "obligation_element_key",
    "obligation_signal",
    "optimal_command",
    "option_flag",
    "option_string",
    "page_file_stem",
    "parse_cli_options",
    "expected_graph_keys",
    "parse_graph_file",
    "model_graphs",
    "graph_for_table",
    "graph_page_for_case",
    "parse_requirement_code",
    "parse_text_model_file",
    "render_graph_page_stub",
    "render_graph_spec",
    "python_declared_page_keys",
    "read_allure_cases",
    "read_allure_results",
    "read_baseline",
    "read_deferred",
    "read_epic_catalog",
    "read_git_info",
    "read_model_json",
    "read_page_module_text",
    "read_page_text",
    "read_pages",
    "read_requirement_documents",
    "read_requirements",
    "read_retired",
    "read_run_results",
    "read_test_id_policy",
    "refresh_legacy",
    "render_completeness_manifest",
    "render_page_stub",
    "render_spec",
    "render_traceability",
    "resolve_data",
    "resolve_keys",
    "route_keys_by_case",
    "resolve_paths",
    "results_command",
    "run_core_check",
    "same_text",
    "same_generated_text",
    "fix_standalone_targets",
    "scan_requirement_refs",
    "scan_unit_requirement_refs",
    "slug",
    "test_id_gate_problems",
    "traceability_command",
    "transliterate",
    "update_baseline",
    "utr_lint_command",
    "validate_config",
    "verify_generated_files",
    "walk_files",
    "write_generated_files",
    "write_model_json",
    "write_requirements_manifest",
    "write_results_manifest",
    "write_test_id_policy",
]
