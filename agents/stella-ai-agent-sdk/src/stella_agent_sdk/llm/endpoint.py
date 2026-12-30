"""Which language model service an agent talks to: OpenAI, or a custom one.

``LLM_PROVIDER=openai`` (the default) uses OpenAI with ``OPENAI_API_KEY``.
``LLM_PROVIDER=custom`` sends every OpenAI-provider call to one server that
speaks the OpenAI chat completions API (LiteLLM, vLLM, Ollama's ``/v1``, ...),
described by the ``CUSTOM_LLM_*`` variables.

Agents name OpenAI models all over the place (per expert, in the Configurator,
as code defaults). A custom server knows none of those names, so with a custom
one ``CUSTOM_LLM_MODEL`` replaces the model of every call.
"""

import logging
import os
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Mapping, Optional
from urllib.parse import urlsplit

if TYPE_CHECKING:
    from stella_agent_sdk.llm.service import LLMConfig

logger = logging.getLogger(__name__)

#: Sent when a custom server needs no key. The OpenAI client insists on one, and
#: left alone it would fall back to OPENAI_API_KEY: a real key, to a stranger.
NO_API_KEY = "not-needed"


@dataclass(frozen=True)
class CustomLLMEndpoint:
    """A server that speaks the OpenAI chat completions API."""

    base_url: str
    model: str
    api_key: str = field(default=NO_API_KEY, repr=False)
    #: ``None``: not sent, the model uses its own default.
    reasoning_effort: Optional[str] = None
    #: Added to the token limit of every call. A model that thinks spends the
    #: limit on its thoughts first; STELLA's short limits then leave no answer.
    extra_tokens: int = 0

    def apply(self, config: "LLMConfig") -> "LLMConfig":
        """``config`` as this server should get it. The original is not changed."""
        return replace(
            config,
            model=self.model,
            base_url=self.base_url,
            api_key=self.api_key,
            reasoning_effort=self.reasoning_effort,
            max_tokens=config.max_tokens + self.extra_tokens,
        )


def custom_endpoint_from_env(env: Optional[Mapping[str, str]] = None) -> Optional[CustomLLMEndpoint]:
    """The custom server the environment describes, or ``None`` for OpenAI.

    Raises ``ValueError`` naming every problem, so an agent stops at startup
    instead of failing at the first thing a participant says.
    """
    source = os.environ if env is None else env

    def read(name: str) -> str:
        return (source.get(name) or "").strip()

    provider = read("LLM_PROVIDER") or "openai"
    if provider == "openai":
        return None
    if provider != "custom":
        raise ValueError(f"LLM_PROVIDER must be 'openai' or 'custom', not {provider!r}")

    problems = []
    base_url = read("CUSTOM_LLM_BASE_URL")
    if not base_url:
        problems.append("CUSTOM_LLM_BASE_URL is not set")
    elif not _is_http_url(base_url):
        problems.append("CUSTOM_LLM_BASE_URL must be an http:// or https:// address")
    model = read("CUSTOM_LLM_MODEL")
    if not model:
        problems.append("CUSTOM_LLM_MODEL is not set")
    raw_extra = read("CUSTOM_LLM_EXTRA_TOKENS") or "0"
    extra_tokens = int(raw_extra) if raw_extra.isascii() and raw_extra.isdigit() else -1
    if extra_tokens < 0:
        problems.append("CUSTOM_LLM_EXTRA_TOKENS must be a whole number, 0 or more")
    if problems:
        raise ValueError(f"LLM_PROVIDER is 'custom', but {'; '.join(problems)}")

    return CustomLLMEndpoint(
        base_url=base_url.rstrip("/"),
        model=model,
        api_key=read("CUSTOM_LLM_API_KEY") or NO_API_KEY,
        reasoning_effort=read("CUSTOM_LLM_REASONING_EFFORT") or None,
        extra_tokens=extra_tokens,
    )


def _is_http_url(value: str) -> bool:
    try:
        parts = urlsplit(value)
        return parts.scheme in ("http", "https") and bool(parts.hostname)
    except ValueError:
        return False
