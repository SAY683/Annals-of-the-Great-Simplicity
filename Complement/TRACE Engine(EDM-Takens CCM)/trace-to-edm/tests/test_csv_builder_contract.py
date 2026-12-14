"""CSV contract regression tests for trace-to-edm."""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from csv_builder import COLUMN_COUNT, TrajectoryCSV  # noqa: E402
from layer1_meta_scm import _compute_consensus_direction, extract_meta_scm_params  # noqa: E402


def test_column_count_contract():
    assert COLUMN_COUNT == 89


def test_all_columns_are_grouped_without_other(tmp_path):
    manager = TrajectoryCSV(csv_path=tmp_path / "trajectory.csv")
    groups = manager.get_columns_by_layer()

    assert len(groups["meta"]) == 7
    assert len(groups["layer1"]) == 30
    assert len(groups["layer2"]) == 4
    assert len(groups["layer3"]) == 48
    assert groups["other"] == []
    assert sum(len(v) for v in groups.values()) == COLUMN_COUNT


def test_provenance_column_is_meta(tmp_path):
    manager = TrajectoryCSV(csv_path=tmp_path / "trajectory.csv")
    groups = manager.get_columns_by_layer()

    assert "trace_data_source" in groups["meta"]


def test_ccm_run_provenance_requires_explicit_flag_for_legacy_records(tmp_path):
    cases = [
        ({"metrics": {"ccm_algorithm_run": True}, "verdict": "CCM_RUN_NOT_CONVERGED"}, 1),
        ({"metrics": {"ccm_algorithm_run": False}, "verdict": "VERIFIABLE"}, 0),
        ({"metrics": {"ccm_algorithm_run": 1}, "verdict": "CCM_PREPARATION_ERROR"}, 1),
        ({"metrics": {"ccm_algorithm_run": 0}, "verdict": "VERIFIABLE"}, 0),
        ({"metrics": {"ccm_algorithm_run": 1.0}, "verdict": "CCM_PREPARATION_ERROR"}, 1),
        ({"metrics": {"ccm_algorithm_run": 0.0}, "verdict": "VERIFIABLE"}, 0),
        ({"metrics": {"ccm_algorithm_run": 2}, "verdict": "LEGACY_UNKNOWN"}, None),
        ({"metrics": {}, "verdict": "VERIFIABLE"}, None),
        ({"metrics": {}, "verdict": "CCM_RUN_NOT_CONVERGED"}, None),
        ({"metrics": {}, "verdict": "CCM_RUN_ERROR"}, None),
        ({"metrics": {}, "verdict": "CCM_PREPARATION_ERROR"}, None),
        ({"metrics": {}, "verdict": "ELIGIBLE_BUT_NOT_RUN"}, None),
        ({"metrics": {}, "verdict": "NARRATIVE_TEXT — CCM failure is a diagnostic signal"}, None),
        ({"metrics": {}, "verdict": "LEGACY_UNKNOWN"}, None),
        ({"metrics": {}, "verdict": "N/A"}, None),
    ]

    for index, (ccm, expected) in enumerate(cases):
        result_path = tmp_path / f"result-{index}.json"
        result_path.write_text(json.dumps({"six_warriors": {"ccm": ccm}}), encoding="utf-8")
        params = extract_meta_scm_params(result_path)
        assert params["ccm_algorithm_run"] == expected, ccm


def test_consensus_direction_is_ate_threshold_label_not_ccm_direction():
    assert _compute_consensus_direction({"ate": 0.1, "ccm_verdict": "reverse", "causallearn_consensus": 0}) == "positive"
    assert _compute_consensus_direction({"ate": -0.1, "ccm_verdict": "forward", "causallearn_consensus": 0}) == "negative"
    assert _compute_consensus_direction({"ate": 0.02, "causallearn_consensus": 0}) == "ambiguous"
    assert _compute_consensus_direction({"ate": "invalid"}) == "ambiguous"


def test_ccm_run_contract_is_present_in_layer1_columns():
    from config import LAYER1_COLUMNS

    definition = next(column for column in LAYER1_COLUMNS if column[0] == "ccm_algorithm_run")
    assert definition[2] is None
