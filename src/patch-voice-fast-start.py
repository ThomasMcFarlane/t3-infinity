"""Eliminate blocking enumerateDevices() on Desktop voice icon click (mo-qmixj4).

Caches ONLY the audio-input device list returned by `enumerateDevices()`
(invalidated on `navigator.mediaDevices` `devicechange`) and pre-warms it
passively at module load without opening the microphone.

Upstream `getMicrophoneId` (`rU`) is left intact so every voice click reads
the saved microphone preference fresh and resolves it against the cached
device list (same-window mic switches take effect immediately).
"""

import re

FAST_START_IMPORT = (
    'import {cachedEnumerateDevices,prewarmAudioDeviceList} from "./trial-voice-fast-start.mjs";\n'
)
PREWARM_STMT = "prewarmAudioDeviceList(globalThis.navigator?.mediaDevices??null);\n"

IDENT = r"[A-Za-z_$][\w$]*"

GET_MIC_ID_RE = re.compile(rf"getMicrophoneId:({IDENT}),")
ENUMERATE_DEVICES_RE = re.compile(r"navigator\.mediaDevices(?:\?)?\.enumerateDevices\(\)")


def is_voice_fast_start_bundle(code: str) -> bool:
    """Identify the chunk owning getMicrophoneId and navigator.mediaDevices.enumerateDevices."""
    return bool(GET_MIC_ID_RE.search(code) and ENUMERATE_DEVICES_RE.search(code))


def patch_cached_enumerate_devices(code: str) -> str:
    """Replace blocking enumerateDevices() calls with devicechange-invalidated cached lookup."""
    if not GET_MIC_ID_RE.search(code):
        raise ValueError("Expected getMicrophoneId anchor in voice bundle")
    patched, count = ENUMERATE_DEVICES_RE.subn(
        "cachedEnumerateDevices(globalThis.navigator?.mediaDevices??null)",
        code,
    )
    if count < 1:
        raise ValueError("Expected at least one navigator.mediaDevices.enumerateDevices() anchor")
    return patched


def patch_voice_fast_start(patch, add_module):
    add_module("voice-fast-start.mjs", "trial-voice-fast-start.mjs")
    patch(
        "voice-fast-start",
        [
            patch_cached_enumerate_devices,
        ],
        prefix=FAST_START_IMPORT + PREWARM_STMT,
        matcher=is_voice_fast_start_bundle,
    )
