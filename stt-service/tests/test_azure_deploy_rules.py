"""The deploy scripts' rules for STT_PROVIDER=azure, run through bash.

Azure recognises one locale at a time and cannot detect the language. A
session deployed with "Auto", the deploy dialog's default, declares none, so
without AZURE_STT_LOCALE every such session fails at its first utterance. The
deployment therefore refuses STT_PROVIDER=azure without it, and the wizards
ask for it, but only when recognition is on Azure.
"""

import os
import shutil
import subprocess

import pytest

_REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
_LIB = os.path.join(_REPO, "scripts", "lib")

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="needs bash")

# Everything validate_configuration requires besides the speech settings.
_BASE_ENV = {
    "POSTGRES_DB": "x", "POSTGRES_USER": "x", "POSTGRES_PASSWORD": "x",
    "OPENAI_API_KEY": "x", "LIVEKIT_API_KEY": "x", "LIVEKIT_API_SECRET": "x",
    "LIVEKIT_URL": "x", "PUBLIC_LIVEKIT_URL": "x", "NODE_ENV": "development",
    "ENV_VAR_ENCRYPTION_KEY": "a" * 64,
}
_AZURE_CREDENTIALS = {"AZURE_SPEECH_KEY": "k", "AZURE_SPEECH_REGION": "westeurope"}


def _bash(script, env):
    full_env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": os.environ.get("HOME", "/tmp")}
    full_env.update(env)
    return subprocess.run(["bash", "-c", script], cwd=_REPO, env=full_env,
                          capture_output=True, text=True, timeout=30)


def _validate(**speech):
    script = (
        f"source {_LIB}/colors.sh; source {_LIB}/validation.sh; "
        # The tool checks are not what is tested here.
        "validate_docker(){ :; }; validate_kubectl(){ :; }; "
        "validate_nodejs(){ :; }; validate_ports(){ :; }; "
        "validate_configuration"
    )
    return _bash(script, {**_BASE_ENV, **speech})


def test_azure_stt_without_a_fallback_locale_is_refused():
    result = _validate(STT_PROVIDER="azure", TTS_PROVIDER="azure", **_AZURE_CREDENTIALS)

    assert result.returncode == 1
    assert "AZURE_STT_LOCALE" in result.stdout + result.stderr


def test_azure_stt_with_a_fallback_locale_is_accepted():
    result = _validate(STT_PROVIDER="azure", TTS_PROVIDER="azure",
                       AZURE_STT_LOCALE="de-CH", **_AZURE_CREDENTIALS)

    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("stt, tts", [("sherpa", "azure"), ("sherpa", "piper"), ("whisper", "piper")])
def test_the_locale_is_not_needed_when_recognition_is_local(stt, tts):
    result = _validate(STT_PROVIDER=stt, TTS_PROVIDER=tts, **_AZURE_CREDENTIALS)

    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("stt, tts, asked", [
    ("azure", "azure", True),
    ("azure", "piper", True),
    ("sherpa", "azure", False),
    ("whisper", "piper", False),
])
def test_the_wizard_asks_for_the_locale_only_for_azure_recognition(stt, tts, asked):
    script = (
        f"source {_LIB}/variables.sh; "
        f'should_skip_wizard_var AZURE_STT_LOCALE "{tts}" "{stt}" && echo skip || echo ask; '
        f'is_var_required_by_selection AZURE_STT_LOCALE "{tts}" "{stt}" && echo required || echo optional; '
        "get_var_default AZURE_STT_LOCALE local"
    )
    skip, required, default = _bash(script, {}).stdout.split()

    assert (skip == "ask") is asked
    assert (required == "required") is asked
    assert default == "de-CH"
