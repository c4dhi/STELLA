"""TTS Providers package."""

from .base import TTSProvider, ProviderCapabilities, VoiceInfo
from .kokoro_provider import KokoroProvider
from .piper_provider import PiperProvider
from .chatterbox_provider import ChatterBoxProvider
from .qwen3_provider import Qwen3Provider
from .azure_provider import AzureTTSProvider

__all__ = [
    'TTSProvider',
    'ProviderCapabilities',
    'VoiceInfo',
    'KokoroProvider',
    'PiperProvider',
    'ChatterBoxProvider',
    'Qwen3Provider',
    'AzureTTSProvider',
]
