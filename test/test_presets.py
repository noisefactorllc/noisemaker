from enum import Enum

import pytest

from noisemaker import value
from noisemaker.composer import Preset, random_member
from noisemaker.presets import PRESETS


def test_presets():
    problems = []

    presets = PRESETS()

    for preset_name in presets:
        try:
            preset = Preset(preset_name, presets)
        except Exception as e:
            problems.append(f"{preset_name} has an error: {e}")

    if problems:
        raise Exception("Some presets have errors:\n    " + "\n    ".join(problems))


@pytest.mark.parametrize("unique", [False, True])
def test_preset_rejects_layer_cycles(unique):
    presets = {
        "a": {"layers": ["b"]},
        "b": {"layers": ["c"], "unique": unique},
        "c": {"layers": ["b"]},
    }

    with pytest.raises(ValueError, match="Cycle detected in preset layers: b -> c -> b"):
        Preset("a", presets)


class Choice(Enum):
    FIRST = 1
    SECOND = 2


@pytest.mark.parametrize("items", [[42], [1, 2], [Choice.FIRST, Choice.SECOND]])
def test_random_member_keeps_first_item_in_iterators(items, monkeypatch):
    monkeypatch.setattr("noisemaker.composer.rng.random_int", lambda low, _high: low)

    assert random_member(iter(items)) == items[0]


def test_random_member_rejects_empty_collections_without_drawing(monkeypatch):
    def unexpected_draw(*_args):
        pytest.fail("random_member drew from an empty collection")

    monkeypatch.setattr("noisemaker.composer.rng.random_int", unexpected_draw)

    with pytest.raises(ValueError, match="at least one member"):
        random_member([])


@pytest.mark.parametrize("preset_name", sorted(PRESETS().keys()))
def test_preset_renders(preset_name, tmp_path):
    # Seed in the order of the Python CLI: value.set_seed, PRESETS(), then the
    # noisemaker.presets.Preset factory, which calls PRESETS() again.
    value.set_seed(1)
    PRESETS()
    preset = Preset(preset_name, PRESETS())
    preset.render(1, shape=[128, 128, None], filename=str(tmp_path / "render.png"))
