from pathlib import Path
from types import SimpleNamespace

import pytest

from noisemaker.dsl.evaluator import evaluate
from noisemaker.dsl.parser import PRESET_KEYS, parse
from noisemaker.dsl.tokenizer import tokenize


@pytest.mark.parametrize("source", ["effect(", "effect(1,", "1 +", "-", "(", "1 ? 2 :"])
def test_truncated_input_reports_end_of_file(source):
    with pytest.raises(ValueError, match="^Unexpected token: EOF$"):
        parse(tokenize(source))


@pytest.mark.parametrize(("condition", "expected"), [(True, 1), (False, 2)])
def test_static_ternary_evaluates_only_the_selected_branch(condition, expected):
    calls = []

    def choose():
        calls.append("choose")
        return condition

    def record(value):
        calls.append(value)
        return value

    ast = parse(tokenize("choose() ? record(1) : record(2)"))
    assert evaluate(ast, {"operations": {"choose": choose, "record": record}}) == expected
    assert calls == ["choose", expected]


@pytest.mark.parametrize(("choose_first", "selected"), [(True, "first"), (False, "second")])
def test_settings_dependent_ternary_evaluates_only_the_selected_branch(choose_first, selected):
    calls = []

    def choose():
        def resolve(settings):
            calls.append("choose")
            return settings["choose_first"]

        return resolve

    def read(key):
        calls.append(key)
        return lambda settings: settings[key]

    ast = parse(tokenize('choose() ? read("first") : read("second")'))
    deferred = evaluate(ast, {"operations": {"choose": choose, "read": read}})
    assert calls == []

    settings = {"choose_first": choose_first, "first": 1, "second": 2}
    assert deferred(settings) == settings[selected]
    assert calls == ["choose", selected]


@pytest.mark.parametrize(
    ("source", "expected"),
    [("_hidden", "_hidden"), ("sample._hidden", None), ("public", "fixture"), ("sample.public", "fixture")],
)
def test_private_attributes_do_not_participate_in_dsl_resolution(source, expected):
    sample = SimpleNamespace(public="fixture", _hidden="internal fixture value")
    context = {"enums": SimpleNamespace(public=sample.public, _hidden=sample._hidden, sample=sample)}

    assert evaluate(parse(tokenize(source)), context) == expected


@pytest.mark.parametrize("operator", ["-", "*"])
@pytest.mark.parametrize(("left", "right"), [("[1, 2]", "[3]"), ("[1]", "[2, 3]")])
def test_elementwise_list_arithmetic_requires_matching_lengths(operator, left, right):
    with pytest.raises(ValueError, match="requires matching lengths"):
        evaluate(parse(tokenize(f"{left} {operator} {right}")))


@pytest.mark.parametrize("source", ["[1] * repetitions()", "repetitions() * [1]"])
@pytest.mark.parametrize(("count", "error"), [(float("inf"), "must be finite"), (1_000_001, "exceeds maximum")])
def test_list_repetition_validates_counts(source, count, error):
    with pytest.raises(ValueError, match=error):
        evaluate(parse(tokenize(source)), {"operations": {"repetitions": lambda: count}})


def test_presets_dsl_parses():
    path = Path(__file__).resolve().parent.parent / "share" / "dsl" / "presets.dsl"
    text = path.read_text()
    ast = parse(tokenize(text), enforce_preset_keys=False)
    presets = ast["body"]["properties"]
    for prop in presets:
        value = prop["value"]
        assert value["type"] == "ObjectExpr"
        keys = {p["key"] for p in value["properties"]}
        assert keys.issubset(PRESET_KEYS)


def test_presets_dsl_leading_dot_numbers_are_fractions():
    path = Path(__file__).resolve().parent.parent / "share" / "dsl" / "presets.dsl"
    ast = parse(tokenize(path.read_text()), enforce_preset_keys=False)
    by_name = {p["key"]: p["value"] for p in ast["body"]["properties"]}
    for name, key, effect, arg, expected in [
        ("convolution-feedback", "post", "conv_feedback", "alpha", 0.5),
        ("corrupt", "post", "warp", "displacement", 0.025),
        ("degauss", "final", "degauss", "displacement", 0.06),
    ]:
        calls = next(p["value"]["elements"] for p in by_name[name]["properties"] if p["key"] == key)
        node = next(c for c in calls if c["callee"]["name"] == effect)["args"]["named"][arg]
        while node["type"] == "BinaryExpr":
            node = node["left"]
        assert node["value"] == expected, f"{name} {effect}({arg}:)"
