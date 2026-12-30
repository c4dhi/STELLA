"""LLM_PROVIDER: OpenAI, or one custom server for every OpenAI-provider call."""

import logging
import types

import pytest

from stella_agent_sdk.llm import LLMConfig, LLMMessage, LLMProvider, LLMResponse, LLMService, custom_endpoint_from_env
from stella_agent_sdk.llm.endpoint import NO_API_KEY
from stella_agent_sdk.llm.service import OpenAIDirectProvider, OpenAILangChainProvider

CUSTOM = {
    "LLM_PROVIDER": "custom",
    "CUSTOM_LLM_BASE_URL": "https://llm.example.org/v1/",
    "CUSTOM_LLM_MODEL": "my-model",
}
NAMES = [*CUSTOM, "CUSTOM_LLM_API_KEY", "CUSTOM_LLM_REASONING_EFFORT", "CUSTOM_LLM_EXTRA_TOKENS", "OPENAI_API_KEY"]


@pytest.fixture
def env(monkeypatch):
    for name in NAMES:
        monkeypatch.delenv(name, raising=False)

    def set_env(**values):
        for name, value in values.items():
            monkeypatch.setenv(name, value)

    return set_env


@pytest.mark.parametrize("values", [{}, {"LLM_PROVIDER": ""}, {"LLM_PROVIDER": "openai", "CUSTOM_LLM_BASE_URL": "x"}])
def test_openai_is_the_default(values):
    assert custom_endpoint_from_env(values) is None


def test_reads_the_custom_server():
    e = custom_endpoint_from_env({
        **CUSTOM, "CUSTOM_LLM_API_KEY": " key ", "CUSTOM_LLM_REASONING_EFFORT": "low", "CUSTOM_LLM_EXTRA_TOKENS": "60",
    })
    assert (e.base_url, e.model, e.api_key, e.reasoning_effort, e.extra_tokens) == (
        "https://llm.example.org/v1", "my-model", "key", "low", 60,
    )
    assert "key" not in repr(e).replace("api_key", "")


@pytest.mark.parametrize("values, words", [
    ({"LLM_PROVIDER": "azure"}, ["'openai' or 'custom'"]),
    ({"LLM_PROVIDER": "custom"}, ["CUSTOM_LLM_BASE_URL is not set", "CUSTOM_LLM_MODEL is not set"]),
    ({**CUSTOM, "CUSTOM_LLM_BASE_URL": "llm.example.org"}, ["http:// or https://"]),
    ({**CUSTOM, "CUSTOM_LLM_EXTRA_TOKENS": "-5"}, ["CUSTOM_LLM_EXTRA_TOKENS"]),
])
def test_names_every_problem(values, words):
    with pytest.raises(ValueError) as error:
        custom_endpoint_from_env(values)
    for word in words:
        assert word in str(error.value)


def test_a_half_configured_server_stops_the_agent_at_startup(env):
    env(LLM_PROVIDER="custom")
    with pytest.raises(ValueError, match="CUSTOM_LLM_BASE_URL"):
        LLMService()


class Recorder:
    def __init__(self):
        self.config = None

    async def generate(self, messages, config, callback=None):
        self.config = config
        return LLMResponse(content="hi", model=config.model, provider="t")

    def get_provider_name(self):
        return "t"


async def sent(config: LLMConfig) -> LLMConfig:
    service = LLMService()
    recorder = Recorder()
    service.providers[config.provider] = recorder
    await service.generate("hello", config)
    return recorder.config


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", [LLMProvider.OPENAI_LANGCHAIN, LLMProvider.OPENAI_DIRECT])
async def test_every_openai_call_goes_to_the_custom_server(env, provider):
    env(**CUSTOM, CUSTOM_LLM_EXTRA_TOKENS="60", CUSTOM_LLM_REASONING_EFFORT="low")
    config = LLMConfig(model="gpt-5.4-mini", max_tokens=3, provider=provider)
    got = await sent(config)
    assert (got.model, got.base_url, got.max_tokens, got.reasoning_effort) == (
        "my-model", "https://llm.example.org/v1", 63, "low",
    )
    assert config.model == "gpt-5.4-mini" and config.max_tokens == 3


@pytest.mark.asyncio
async def test_openai_other_providers_and_a_config_with_its_own_server_are_left_alone(env):
    env(OPENAI_API_KEY="k")
    config = LLMConfig(model="gpt-5.4-mini")
    assert await sent(config) is config
    env(**CUSTOM)
    for untouched in (LLMConfig(provider=LLMProvider.OLLAMA), LLMConfig(base_url="http://other/v1")):
        assert await sent(untouched) is untouched


def test_the_openai_key_is_never_sent_to_a_custom_server(env):
    pytest.importorskip("openai")
    env(OPENAI_API_KEY="sk-real", **CUSTOM)
    config = custom_endpoint_from_env().apply(LLMConfig())
    provider = OpenAIDirectProvider()
    assert provider._get_client(config).api_key == NO_API_KEY
    assert provider._get_client(config) is provider._get_client(config)
    assert provider._get_client(LLMConfig(base_url="http://other/v1")).api_key == NO_API_KEY


def test_no_openai_key_is_needed_with_a_custom_server(env):
    pytest.importorskip("openai")
    env(**CUSTOM)
    assert LLMProvider.OPENAI_DIRECT in LLMService().providers


def test_langchain_gets_the_server_and_pools_per_server(env):
    made = []
    provider = OpenAILangChainProvider()
    provider.available = True
    provider.ChatOpenAI = lambda **kwargs: made.append(kwargs) or object()
    env(**CUSTOM)
    custom = custom_endpoint_from_env().apply(LLMConfig())
    assert provider._get_client(custom, True) is provider._get_client(custom, True)
    provider._get_client(LLMConfig(), True)
    assert made[0]["base_url"] == "https://llm.example.org/v1" and made[0]["api_key"] == NO_API_KEY
    assert not {"base_url", "api_key", "reasoning_effort"} & set(made[1])


@pytest.mark.asyncio
@pytest.mark.parametrize("content, warns", [("", True), ("Yes", False)])
async def test_an_answer_cut_off_before_it_began_is_explained(env, caplog, content, warns):
    env(**CUSTOM)

    class Completions:
        async def create(self, **kwargs):
            message = types.SimpleNamespace(content=content, tool_calls=None)
            return types.SimpleNamespace(
                choices=[types.SimpleNamespace(message=message, finish_reason="length")], usage=None,
            )

    provider = OpenAIDirectProvider()
    provider.available = True
    provider._get_client = lambda config: types.SimpleNamespace(chat=types.SimpleNamespace(completions=Completions()))
    with caplog.at_level(logging.WARNING):
        await provider.generate([LLMMessage("user", "hi")], LLMConfig(max_tokens=3))
    assert ("CUSTOM_LLM_EXTRA_TOKENS" in caplog.text) is warns
