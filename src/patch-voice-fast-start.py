"""Eliminate blocking enumerateDevices() on Desktop voice icon click (mo-qmixj4)."""

import re

FAST_START_IMPORT = 'import {resolveCachedMicrophoneId} from "./trial-voice-fast-start.mjs";\n'

IDENT = r"[A-Za-z_$][\w$]*"

GET_MIC_ID_RE = re.compile(rf"getMicrophoneId:({IDENT}),")


def is_voice_fast_start_bundle(code: str) -> bool:
    """Identify the chunk owning getMicrophoneId and navigator.mediaDevices.enumerateDevices."""
    return bool(GET_MIC_ID_RE.search(code) and "enumerateDevices" in code)


def patch_cached_microphone_id(code: str) -> str:
    """Replace blocking enumerateDevices-backed getMicrophoneId with a cached non-blocking resolver."""
    matches = list(GET_MIC_ID_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(f"Expected one getMicrophoneId anchor, found {len(matches)}")
    match = matches[0]
    fn_name = match.group(1)
    replacement = (
        f"getMicrophoneId:()=>resolveCachedMicrophoneId({fn_name},"
        f"globalThis.navigator?.mediaDevices??null),"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_voice_fast_start(patch, add_module):
    add_module("voice-fast-start.mjs", "trial-voice-fast-start.mjs")
    patch(
        "voice-fast-start",
        [
            patch_cached_microphone_id,
        ],
        prefix=FAST_START_IMPORT,
        matcher=is_voice_fast_start_bundle,
    )
