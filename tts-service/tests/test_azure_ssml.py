"""SSML construction for the Azure TTS provider.

_build_ssml is the only place user text is put on the wire as markup, so every
assertion here parses the result as real XML instead of matching substrings:
a test that only greps would pass on SSML Azure rejects.

    cd tts-service && python -m pytest tests/test_azure_ssml.py
"""

import xml.etree.ElementTree as ET

import pytest

SYNTHESIS_NS = "http://www.w3.org/2001/10/synthesis"
XML_LANG = "{http://www.w3.org/XML/1998/namespace}lang"
VOICE = "en-US-JennyNeural"


def parse(ssml):
    """Parse and return the <speak> root, failing loudly on malformed SSML."""
    try:
        return ET.fromstring(ssml)
    except ET.ParseError as exc:  # pragma: no cover - only on a regression
        pytest.fail(f"_build_ssml produced XML Azure would reject: {exc}\n{ssml}")


def test_speak_element_carries_the_namespace_and_locale(make_provider):
    ssml = make_provider()._build_ssml("Good morning", VOICE, "en-US", 1.0)
    root = parse(ssml)
    assert root.tag == f"{{{SYNTHESIS_NS}}}speak"
    assert root.get("version") == "1.0"
    assert root.get(XML_LANG) == "en-US"


def test_voice_element_wraps_the_text(make_provider):
    ssml = make_provider()._build_ssml("Good morning", VOICE, "en-US", 1.0)
    voice = parse(ssml).find(f"{{{SYNTHESIS_NS}}}voice")
    assert voice is not None
    assert voice.get("name") == VOICE
    assert voice.text == "Good morning"


def test_text_special_characters_survive_as_text_not_markup(make_provider):
    text = 'Fish & chips < 5 > 3, she said "hello" and \'goodbye\' <break/>'
    ssml = make_provider()._build_ssml(text, VOICE, "en-US", 1.0)
    voice = parse(ssml).find(f"{{{SYNTHESIS_NS}}}voice")
    assert voice.text == text
    assert len(list(voice)) == 0, "escaped text must not become child elements"


def test_a_voice_name_with_a_quote_cannot_break_out_of_the_attribute(make_provider):
    ssml = make_provider()._build_ssml("hi", 'evil" onload="x', "en-US", 1.0)
    voice = parse(ssml).find(f"{{{SYNTHESIS_NS}}}voice")
    assert voice.get("name") == 'evil" onload="x'


def test_no_prosody_element_at_normal_speed(make_provider):
    ssml = make_provider()._build_ssml("Good morning", VOICE, "en-US", 1.0)
    assert parse(ssml).find(f".//{{{SYNTHESIS_NS}}}prosody") is None


@pytest.mark.parametrize("speed,rate", [
    (1.15, "+15.00%"),
    (0.75, "-25.00%"),
    (2.0, "+100.00%"),
    (0.5, "-50.00%"),
])
def test_prosody_rate_is_a_signed_percentage(make_provider, speed, rate):
    ssml = make_provider()._build_ssml("Good morning", VOICE, "en-US", speed)
    prosody = parse(ssml).find(f".//{{{SYNTHESIS_NS}}}prosody")
    assert prosody is not None
    assert prosody.get("rate") == rate
    assert prosody.text == "Good morning"


def test_prosody_sits_inside_the_voice_element(make_provider):
    ssml = make_provider()._build_ssml("Good morning", VOICE, "en-US", 1.15)
    voice = parse(ssml).find(f"{{{SYNTHESIS_NS}}}voice")
    assert [child.tag for child in voice] == [f"{{{SYNTHESIS_NS}}}prosody"]
    assert voice.text is None, "the text must be inside prosody, not beside it"


def test_locale_is_the_one_passed_in_not_the_voices(make_provider):
    # _resolve_voice decides the locale; _build_ssml only stamps it.
    ssml = make_provider()._build_ssml("hi", VOICE, "fr-FR", 1.0)
    assert parse(ssml).get(XML_LANG) == "fr-FR"
