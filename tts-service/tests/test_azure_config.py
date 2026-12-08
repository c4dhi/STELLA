"""Configuration of the Azure TTS provider: voices, languages, capabilities.

Everything here is decided from the environment at construction time and
involves no synthesis: which voice a request gets, what the deploy UI's voice
picker is told, and that the defaults in the code are the ones `.env.example`
documents.

    cd tts-service && python -m pytest tests/test_azure_config.py
"""

import os
import re

import pytest

FEMALE = {"de": "de-DE-SeraphinaMultilingualNeural", "en": "en-US-JennyNeural",
          "fr": "fr-FR-DeniseNeural", "it": "it-IT-ElsaNeural"}
MALE = {"de": "de-DE-ConradNeural", "en": "en-US-GuyNeural",
        "fr": "fr-FR-HenriNeural", "it": "it-IT-DiegoNeural"}


# ---------------------------------------------------------------------------
# _parse_env_map
# ---------------------------------------------------------------------------

def test_parse_env_map_reads_pairs(azure_module):
    assert azure_module._parse_env_map("de=de-DE,en=en-US") == {"de": "de-DE", "en": "en-US"}


def test_parse_env_map_tolerates_spaces_and_empty_entries(azure_module):
    assert azure_module._parse_env_map(" de = de-DE , , en=en-US ,") == {
        "de": "de-DE", "en": "en-US"}


def test_parse_env_map_skips_malformed_pairs_instead_of_failing(azure_module):
    # One bad pair costs that language, not the whole service.
    assert azure_module._parse_env_map("de=de-DE,garbage,fr=,=x,it=it-IT") == {
        "de": "de-DE", "it": "it-IT"}


def test_parse_env_map_lowercases_keys_only(azure_module):
    # Keys are language codes we look up; values are Azure voice names and are
    # case-sensitive on the wire.
    assert azure_module._parse_env_map("DE=de-DE-KatjaNeural") == {"de": "de-DE-KatjaNeural"}


def test_parse_env_map_keeps_equals_signs_in_the_value(azure_module):
    assert azure_module._parse_env_map("de=a=b") == {"de": "a=b"}


def test_parse_env_map_of_empty_string_is_empty(azure_module):
    assert azure_module._parse_env_map("") == {}


# ---------------------------------------------------------------------------
# _normalize_language / _voice_locale
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    ("de", "de"),
    ("de-CH", "de"),
    ("de_AT", "de"),
    ("DE-ch", "de"),
    ("  fr-FR  ", "fr"),
    ("", None),
    ("auto", None),
    ("AUTO", None),
    (None, None),
])
def test_normalize_language(make_provider, raw, expected):
    assert make_provider()._normalize_language(raw) == expected


def test_voice_locale_is_the_voices_own_locale(make_provider):
    # A mismatched xml:lang changes pronunciation, so the voice's locale wins
    # over whatever language the request named.
    provider = make_provider()
    assert provider._voice_locale("de-CH-LeniNeural", "de") == "de-CH"
    assert provider._voice_locale("en-GB-RyanNeural", "de") == "en-GB"


def test_voice_locale_of_an_unpatterned_name_is_the_requests_language(make_provider):
    assert make_provider()._voice_locale("MyBrandVoice", "de") == "de"


# ---------------------------------------------------------------------------
# which voice a request gets
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("language,expected", sorted(FEMALE.items()))
def test_the_requests_language_selects_the_voice(make_provider, language, expected):
    voice, locale = make_provider()._resolve_voice(None, language)
    assert voice == expected
    assert locale == expected.rsplit("-", 1)[0]


def test_a_region_on_the_requests_language_is_ignored(make_provider):
    # The agent's resolver emits "de"; a caller that says "de-CH" still means
    # the German voice of the map.
    assert make_provider()._resolve_voice(None, "de-CH")[0] == FEMALE["de"]


def test_gender_selects_the_map(make_provider):
    provider = make_provider(AZURE_TTS_VOICE_GENDER="male")
    assert provider._resolve_voice(None, "de")[0] == MALE["de"]
    assert provider._default_voice == MALE["en"]


# ---------------------------------------------------------------------------
# AZURE_TTS_LANGUAGE: the language of a request that names none
# ---------------------------------------------------------------------------

def test_the_default_language_is_english(make_provider):
    provider = make_provider()
    assert provider._language == "en"
    assert provider._default_voice == FEMALE["en"]


@pytest.mark.parametrize("value", ["de", "DE", " de ", "de-CH", "de_AT"])
def test_azure_tts_language_selects_the_default_voice(make_provider, value):
    provider = make_provider(AZURE_TTS_LANGUAGE=value)

    assert provider._language == "de"
    assert provider._default_voice == FEMALE["de"]
    for nothing in (None, "", "auto"):
        assert provider._resolve_voice(None, nothing) == (FEMALE["de"], "de-DE")


@pytest.mark.parametrize("value", ["", "  ", "auto", None])
def test_an_empty_azure_tts_language_means_english(make_provider, value):
    assert make_provider(AZURE_TTS_LANGUAGE=value)._language == "en"


def test_a_requests_own_language_still_wins(make_provider):
    # The setting is only the default: the service is shared by agents that
    # may speak different languages, and each request carries its own.
    provider = make_provider(AZURE_TTS_LANGUAGE="de")
    assert provider._resolve_voice(None, "fr") == (FEMALE["fr"], "fr-FR")


def test_a_default_language_without_a_voice_stops_the_service(make_provider):
    """Raised by initialize(), which the engine lets through for the selected
    provider. The message names both settings and what the map does list."""
    import fakes

    provider = make_provider(AZURE_TTS_VOICE_FEMALE="de=de-CH-LeniNeural,fr=fr-CH-ArianeNeural")

    with pytest.raises(ValueError) as excinfo:
        fakes.run(provider.initialize())

    message = str(excinfo.value)
    assert "AZURE_TTS_LANGUAGE='en' has no voice in AZURE_TTS_VOICE_FEMALE" in message
    assert "it lists: de, fr" in message


def test_one_language_needs_one_setting_not_a_second_voice(make_provider):
    import fakes

    provider = make_provider(AZURE_TTS_VOICE_FEMALE="de=de-CH-LeniNeural",
                             AZURE_TTS_LANGUAGE="de")

    assert fakes.run(provider.initialize()) is True
    assert provider._resolve_voice(None, None) == ("de-CH-LeniNeural", "de-CH")


@pytest.mark.parametrize("value", ["", "  ", None])
def test_an_empty_gender_means_female(make_provider, value):
    assert make_provider(AZURE_TTS_VOICE_GENDER=value)._default_voice == FEMALE["en"]


def test_an_unknown_gender_stops_the_service(make_provider):
    """A typo here must not quietly pick the other voice. The constructor
    raises, and the engine does not guard the selected provider's."""
    with pytest.raises(ValueError, match="AZURE_TTS_VOICE_GENDER='femail'"):
        make_provider(AZURE_TTS_VOICE_GENDER="femail")


def test_custom_voice_maps_replace_the_defaults(make_provider):
    provider = make_provider(
        AZURE_TTS_VOICE_FEMALE="de=de-CH-LeniNeural,en=en-GB-AbbiNeural")
    assert provider._resolve_voice(None, "de") == ("de-CH-LeniNeural", "de-CH")
    assert provider._resolve_voice(None, "en") == ("en-GB-AbbiNeural", "en-GB")


def test_a_request_without_a_language_is_spoken_in_english(make_provider, capsys):
    provider = make_provider()
    capsys.readouterr()

    for nothing in (None, "", "auto"):
        assert provider._resolve_voice(None, nothing) == (FEMALE["en"], "en-US")

    assert "No female voice" not in capsys.readouterr().out   # nothing to warn about


def test_an_unmapped_language_gets_the_default_voice_and_warns_once(make_provider, capsys):
    provider = make_provider()
    capsys.readouterr()

    for _ in range(3):
        assert provider._resolve_voice(None, "pt") == (FEMALE["en"], "en-US")

    out = capsys.readouterr().out
    assert out.count("No female voice for language 'pt'") == 1


def test_an_explicit_voice_overrides_the_map(make_provider):
    provider = make_provider()
    assert provider._resolve_voice("de-CH-JanNeural", "en") == ("de-CH-JanNeural", "de-CH")


def test_an_explicit_voice_is_passed_through_verbatim_never_substituted(make_provider):
    """A voice picked in the deploy UI goes to Azure as it is. An unknown name
    then fails the request at Azure: there is no fallback voice, because a
    silent substitute is how a wrong voice goes unnoticed."""
    provider = make_provider()
    for name in ("en_US_amy", "af_bella", "Xb7hH8MSUJpSbSDYk0k2"):
        assert provider._resolve_voice(name, "de")[0] == name


# ---------------------------------------------------------------------------
# how a setting is read
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("value", ["", "   ", None])
def test_an_empty_voice_map_means_the_documented_one(make_provider, value):
    """A manifest that forwards the variable empty must behave like one that
    does not set it, not like a provider without voices."""
    provider = make_provider(AZURE_TTS_VOICE_FEMALE=value, AZURE_TTS_VOICE_MALE=value)

    assert provider._voices_female == FEMALE
    assert provider._voices_male == MALE


def test_settings_tolerate_an_inline_comment(make_provider):
    """docker's own --env-file parser keeps `VALUE   # comment` whole, and
    .env.example comments its lines that way."""
    import fakes

    provider = make_provider(
        AZURE_SPEECH_REGION="westeurope   # where the resource lives",
        AZURE_TTS_LANGUAGE="de   # requests without a language",
        AZURE_TTS_VOICE_GENDER="male           # female | male",
        AZURE_TTS_VOICE_MALE="de=de-CH-JanNeural,en=en-GB-RyanNeural  # regional",
        AZURE_TTS_MAX_CONCURRENCY="8             # at once",
    )

    assert provider._gender == "male"
    assert provider._language == "de"
    assert provider._default_voice == "de-CH-JanNeural"
    assert provider._max_concurrency == 8
    assert fakes.run(provider.initialize()) is True


def test_env_example_works_when_its_comments_reach_the_process(make_provider, set_env,
                                                               azure_sdk):
    """.env.example, line for line, the way `docker run --env-file` hands it
    over: nothing after the `=` is stripped."""
    import fakes

    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".env.example")
    if not os.path.isfile(path):
        pytest.skip(".env.example is not present (running outside the repo)")
    raw = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            match = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$", line.rstrip("\n"))
            if match and match.group(1).startswith("AZURE_TTS_"):
                raw[match.group(1)] = match.group(2)
    assert "#" in raw["AZURE_TTS_VOICE_GENDER"], "this test needs a commented line to mean anything"

    provider = make_provider(**raw)

    assert fakes.run(provider.initialize()) is True
    assert provider._gender == "female"
    assert provider._language == "en"
    assert provider._max_concurrency == 4
    assert provider._voices_female == FEMALE and provider._voices_male == MALE
    assert azure_sdk.config.region == "westeurope"


# ---------------------------------------------------------------------------
# pool size
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    (None, 4),
    ("", 4),
    ("1", 1),
    ("8", 8),
    ("0", 4),        # at least one lane, or nothing could ever be synthesized
    ("-2", 4),
    ("many", 4),     # a nonsense number costs throughput, not the service
])
def test_read_max_concurrency(make_provider, raw, expected):
    assert make_provider(AZURE_TTS_MAX_CONCURRENCY=raw)._max_concurrency == expected


# ---------------------------------------------------------------------------
# the defaults in the code are the defaults in the documentation
# ---------------------------------------------------------------------------

def _env_example():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".env.example")
    if not os.path.isfile(path):
        pytest.skip(".env.example is not present (running outside the repo)")
    values = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            match = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", line)
            if match:
                values[match.group(1)] = re.sub(r"\s+#.*$", "", match.group(2).strip())
    return values


def test_class_defaults_match_the_documented_configuration(azure_module, make_provider):
    documented = _env_example()
    cls = azure_module.AzureTTSProvider

    assert cls.DEFAULT_VOICES_FEMALE == documented["AZURE_TTS_VOICE_FEMALE"]
    assert cls.DEFAULT_VOICES_MALE == documented["AZURE_TTS_VOICE_MALE"]
    assert str(cls.DEFAULT_MAX_CONCURRENCY) == documented["AZURE_TTS_MAX_CONCURRENCY"]
    assert make_provider()._gender == documented["AZURE_TTS_VOICE_GENDER"]
    assert cls.DEFAULT_LANGUAGE == documented["AZURE_TTS_LANGUAGE"]
    # Key and region have no default anywhere.
    assert documented.get("AZURE_SPEECH_KEY", "") == ""
    assert documented.get("AZURE_SPEECH_REGION", "") == ""


def test_the_default_maps_are_the_ones_this_file_expects(azure_module):
    cls = azure_module.AzureTTSProvider
    assert azure_module._parse_env_map(cls.DEFAULT_VOICES_FEMALE) == FEMALE
    assert azure_module._parse_env_map(cls.DEFAULT_VOICES_MALE) == MALE
    assert cls.SAMPLE_RATE == 24000        # what the agent plays every chunk at


# ---------------------------------------------------------------------------
# name / availability
# ---------------------------------------------------------------------------

def test_provider_name_and_availability(make_provider, azure_module, monkeypatch, capsys):
    provider = make_provider()
    assert provider.name == "azure"
    assert provider.is_available is True

    monkeypatch.setattr(azure_module, "AZURE_SDK_AVAILABLE", False)
    assert provider.is_available is False


def test_a_missing_sdk_names_the_build_arg(make_provider, azure_module, monkeypatch, capsys):
    """An image built for another provider: the operator has to be told what
    to build, not just that something is unavailable."""
    monkeypatch.setattr(azure_module, "AZURE_SDK_AVAILABLE", False)

    make_provider()

    assert "--build-arg TTS_PROVIDER=azure" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# capabilities: what the deploy UI's voice picker is told
# ---------------------------------------------------------------------------

def test_capabilities_report_four_languages_and_eight_voices(make_provider):
    caps = make_provider().get_capabilities()
    assert caps.languages == ["de", "en", "fr", "it"]
    assert [v.id for v in caps.voices] == [
        # the female map, sorted by language, then the male map
        FEMALE["de"], FEMALE["en"], FEMALE["fr"], FEMALE["it"],
        MALE["de"], MALE["en"], MALE["fr"], MALE["it"],
    ]
    assert caps.default_voice == FEMALE["en"]
    assert caps.supports_voice_selection is True


def test_capabilities_format_display_names(make_provider):
    by_id = {v.id: v for v in make_provider().get_capabilities().voices}
    assert by_id["de-DE-SeraphinaMultilingualNeural"].display_name == "SeraphinaMultilingual (de-DE, female)"
    assert by_id["de-DE-ConradNeural"].display_name == "Conrad (de-DE, male)"
    assert by_id["it-IT-DiegoNeural"].display_name == "Diego (it-IT, male)"
    assert by_id["de-DE-SeraphinaMultilingualNeural"].languages == ["de"]
    assert by_id["de-DE-SeraphinaMultilingualNeural"].default_language == "de"


def test_capabilities_dedupe_a_voice_listed_in_both_gender_maps(make_provider):
    provider = make_provider(
        AZURE_TTS_VOICE_FEMALE="de=de-CH-LeniNeural",
        AZURE_TTS_VOICE_MALE="de=de-CH-LeniNeural,en=en-GB-RyanNeural",
    )
    caps = provider.get_capabilities()
    assert [v.id for v in caps.voices] == ["de-CH-LeniNeural", "en-GB-RyanNeural"]
    # First listing wins, so the duplicate keeps its female label.
    assert caps.voices[0].display_name == "Leni (de-CH, female)"
    assert caps.languages == ["de", "en"]


def test_capabilities_union_the_languages_of_both_maps(make_provider):
    provider = make_provider(
        AZURE_TTS_VOICE_FEMALE="it=it-IT-ElsaNeural,de=de-DE-KatjaNeural",
        AZURE_TTS_VOICE_MALE="en=en-US-GuyNeural",
    )
    assert provider.get_capabilities().languages == ["de", "en", "it"]


def test_capabilities_with_a_single_voice_report_no_selection(make_provider):
    provider = make_provider(
        AZURE_TTS_VOICE_FEMALE="de=de-CH-LeniNeural",
        AZURE_TTS_VOICE_MALE="de=de-CH-LeniNeural",
        AZURE_TTS_LANGUAGE="de",
    )
    caps = provider.get_capabilities()
    assert len(caps.voices) == 1
    assert caps.supports_voice_selection is False
    assert caps.default_voice == "de-CH-LeniNeural"


def test_capabilities_keep_an_unpatterned_voice_name_intact(make_provider):
    provider = make_provider(
        AZURE_TTS_VOICE_FEMALE="de=MyBrandVoice",
        AZURE_TTS_VOICE_MALE="de=MyBrandVoice",
    )
    caps = provider.get_capabilities()
    assert [v.id for v in caps.voices] == ["MyBrandVoice"]
    assert caps.voices[0].display_name == "MyBrandVoice (de, female)"


def test_azure_is_not_kept_warm(azure_module):
    """The keep-alive's "Hi." would be a billed request; the server must skip it."""
    assert azure_module.AzureTTSProvider.keep_warm is False
