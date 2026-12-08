"""Environment parsing helpers in providers/azure_provider.py.

Small, pure functions, but they decide whether a container that was handed
``VAD_THRESHOLD=0.5  # stricter`` starts with 0.5 or crashes, whether an
unparseable number takes a default or takes the service down, and whether an
unusable ``AZURE_STT_LOCALE`` is caught at startup.

    cd stt-service && python -m pytest tests/test_azure_env.py
"""

import pytest


@pytest.fixture
def env(azure_module, monkeypatch):
    """Set/unset variables and read them back through the helpers."""
    def _set(**values):
        for name, value in values.items():
            if value is None:
                monkeypatch.delenv(name, raising=False)
            else:
                monkeypatch.setenv(name, value)
    return _set


# --------------------------------------------------------------------------
# _env_str: whitespace only, never a '#'
# --------------------------------------------------------------------------
def test_env_str_returns_the_default_when_unset(azure_module, env):
    env(SOME_VAR=None)
    assert azure_module._env_str("SOME_VAR", "fallback") == "fallback"


def test_env_str_trims_whitespace(azure_module, env):
    env(SOME_VAR="  de-CH \n")
    assert azure_module._env_str("SOME_VAR") == "de-CH"


def test_env_str_treats_whitespace_only_as_unset(azure_module, env):
    env(SOME_VAR="   ")
    assert azure_module._env_str("SOME_VAR", "fallback") == "fallback"


def test_env_str_keeps_a_hash(azure_module, env):
    """A '#' is legal in a key or an endpoint path; only the numeric/enum
    reader is allowed to treat it as a comment."""
    env(SOME_VAR="abc#def")
    assert azure_module._env_str("SOME_VAR") == "abc#def"


# --------------------------------------------------------------------------
# _env_scalar / _env_int / _env_float: tolerate a trailing comment
# --------------------------------------------------------------------------
def test_env_scalar_strips_an_inline_comment(azure_module, env):
    env(SOME_VAR="800   # Silence before MAYBE_ENDING")
    assert azure_module._env_scalar("SOME_VAR", "0") == "800"


def test_env_scalar_falls_back_when_the_value_is_only_a_comment(azure_module, env):
    env(SOME_VAR="# nothing here")
    assert azure_module._env_scalar("SOME_VAR", "42") == "42"


def test_env_int_reads_a_commented_value(azure_module, env):
    env(SOME_VAR="5000 # documented maximum")
    assert azure_module._env_int("SOME_VAR", 1) == 5000


def test_env_int_accepts_a_float_string(azure_module, env):
    env(SOME_VAR="300.0")
    assert azure_module._env_int("SOME_VAR", 1) == 300


def test_env_int_warns_and_defaults_on_junk(azure_module, env, capsys):
    env(SOME_VAR="not-a-number")
    assert azure_module._env_int("SOME_VAR", 7) == 7
    assert "SOME_VAR" in capsys.readouterr().out


def test_env_float_reads_a_commented_value(azure_module, env):
    env(SOME_VAR="0.008 # -40dB")
    assert azure_module._env_float("SOME_VAR", 1.0) == 0.008


def test_env_float_defaults_on_junk(azure_module, env):
    env(SOME_VAR="")
    assert azure_module._env_float("SOME_VAR", 0.3) == 0.3


# --------------------------------------------------------------------------
# _parse_locale_map
# --------------------------------------------------------------------------
def test_parse_locale_map_reads_the_documented_default(azure_module):
    parsed = azure_module._parse_locale_map(azure_module.DEFAULT_LOCALE_MAP)
    assert parsed == {"de": "de-DE", "en": "en-US", "fr": "fr-FR", "it": "it-IT"}


def test_parse_locale_map_lowercases_only_the_iso_key(azure_module):
    parsed = azure_module._parse_locale_map("DE=de-CH")
    assert parsed == {"de": "de-CH"}      # the locale keeps its casing


def test_parse_locale_map_tolerates_spacing(azure_module):
    assert azure_module._parse_locale_map(" de = de-CH , en = en-GB ") == {
        "de": "de-CH", "en": "en-GB",
    }


def test_parse_locale_map_skips_malformed_entries(azure_module):
    assert azure_module._parse_locale_map("de=de-CH,,broken,=x,fr=") == {"de": "de-CH"}


def test_parse_locale_map_of_an_empty_string_is_empty(azure_module):
    assert azure_module._parse_locale_map("") == {}


# --------------------------------------------------------------------------
# _base_language / _parse_fallback_locale: AZURE_STT_LOCALE
# --------------------------------------------------------------------------
@pytest.mark.parametrize("locale, language", [
    ("de-CH", "de"), ("en-US", "en"), ("EN-gb", "en"), ("zh-Hans-CN", "zh"),
])
def test_base_language_is_the_part_before_the_region(azure_module, locale, language):
    assert azure_module._base_language(locale) == language


@pytest.mark.parametrize("raw, expected", [
    ("", ""),
    ("   ", ""),
    ("en-US", "en-US"),
    (" en-US ", "en-US"),
    ("zh-Hans-CN", "zh-Hans-CN"),
])
def test_the_fallback_locale_is_nothing_or_one_locale(azure_module, raw, expected):
    assert azure_module._parse_fallback_locale(raw) == expected


@pytest.mark.parametrize("raw", ["de-DE,en-US", "de-DE, en-US", "en-US,"])
def test_a_list_of_locales_is_rejected(azure_module, raw):
    # Azure could identify the language among several; this provider does not
    # use that, so a list must not be read as "the first one".
    with pytest.raises(ValueError, match="exactly one locale"):
        azure_module._parse_fallback_locale(raw)


@pytest.mark.parametrize("raw", ["de", "english", "de_CH", "de-", "de-CH;en-US"])
def test_anything_that_is_not_a_full_locale_is_rejected(azure_module, raw):
    with pytest.raises(ValueError, match="not a full locale"):
        azure_module._parse_fallback_locale(raw)
