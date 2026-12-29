"""Expectation contracts shared by the requirements and orchestrator benchmarks."""

import json
from pathlib import Path
import re
from typing import Annotated, Any, Literal, NotRequired, TypedDict

from pydantic import Field, TypeAdapter, ValidationError

REPO_ROOT = Path(__file__).resolve().parents[1]

Count = Annotated[int, Field(ge=0)]
Ratio = Annotated[float, Field(ge=0, le=1)]
# Keep whitespace handling consistent with str.strip() in concept scoring.
NonBlank = Annotated[str, Field(pattern=re.compile(r"\S"))]
Terms = Annotated[list[NonBlank], Field(min_length=1)]


class Concept(TypedDict):
    keywords: Terms
    label: NotRequired[NonBlank]
    match: NotRequired[Literal["same_requirement", "across_set"]]


class Metadata(TypedDict, total=False):
    name: str
    description: str


class RequirementExpectations(Metadata, total=False):
    minimum_requirements: Count
    maximum_duplicate_requirements: Count
    minimum_shall_format_ratio: Ratio
    minimum_review_score: Count
    minimum_average_word_count: Annotated[float, Field(ge=0, allow_inf_nan=False)]
    require_sequential_ids: bool
    maximum_short_requirements: Count
    minimum_concept_coverage_ratio: Ratio
    must_include_concepts: Annotated[list[Concept], Field(min_length=1)]
    must_exclude_keywords: Terms


class OrchestratorExpectations(Metadata, total=False):
    expected_primary_action: NonBlank
    expected_current_stage: NonBlank
    require_enabled_primary: bool
    expected_has_baseline_test_suite: bool
    expected_upstream_changed: bool
    expected_changed_item_count: Count
    minimum_impact_precision: Ratio
    minimum_impact_recall: Ratio
    minimum_unchanged_preservation_ratio: Ratio
    minimum_false_update_recommendations_avoided: Count
    expected_full_regenerate_false_update_recommendations: Count
    expected_impact_false_update_recommendations: Count
    expected_resume_action_match: bool
    expected_analysis_available_while_mutation_blocked: bool
    expected_blocker_codes: Terms


REQUIREMENTS = TypeAdapter(RequirementExpectations)
ORCHESTRATOR = TypeAdapter(OrchestratorExpectations)


class ExpectationError(ValueError):
    """A benchmark fixture is missing usable expectations."""


def report_path(path: Path) -> str:
    return str(path.relative_to(REPO_ROOT) if path.is_relative_to(REPO_ROOT) else path)


def _unique_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate key {key!r}")
        result[key] = value
    return result


def load_expectation(path: Path, schema: TypeAdapter, *, strict: bool) -> dict[str, Any] | None:
    if not strict and not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_keys if strict else None)
        if strict:
            schema.validate_python(data, strict=True, extra="forbid")
            if data.keys() <= {"name", "description"}:
                raise ValueError("expected at least one assertion")
            if "minimum_concept_coverage_ratio" in data and "must_include_concepts" not in data:
                raise ValueError("minimum_concept_coverage_ratio requires must_include_concepts")
    except ValidationError as exc:
        error = exc.errors(include_input=False)[0]
        field = ".".join(map(str, error["loc"])) or "JSON object"
        raise ExpectationError(f"{report_path(path)}: {field}: {error['msg']}") from exc
    except OSError as exc:
        raise ExpectationError(f"{report_path(path)}: {exc.strerror}") from exc
    except ValueError as exc:
        raise ExpectationError(f"{report_path(path)}: {exc}") from exc
    return data


def require_checks(results: list[dict[str, Any]]) -> None:
    if not results:
        raise ExpectationError("no benchmark fixtures were evaluated")
    # A recognized option can still emit no assertion, e.g. require_sequential_ids=false.
    for result in results:
        if not result["expectation_result"]["checks"]:
            path = result["expectation_file"] or result["input_file"]
            raise ExpectationError(f"{path}: no benchmark checks were evaluated")
