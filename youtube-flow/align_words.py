"""Word timestamps for a voice take (12-10, kit captionAlign 'whisper').

Usage: python align_words.py <16 kHz mono 16-bit WAV> <out.json>
Writes [{"w": word, "s": start, "e": end}, ...] (seconds). A local
faster-whisper model on the CPU, no API call. Model: env YT_ALIGN_MODEL
(default base.en). Exit code 1 on any failure: the renderer then keeps
its estimated caption times.
"""
import json
import os
import sys
import wave


def main():
    src, out = sys.argv[1], sys.argv[2]
    import numpy as np
    from faster_whisper import WhisperModel

    with wave.open(src) as f:
        if f.getsampwidth() != 2 or f.getnchannels() != 1:
            raise SystemExit("align_words: need 16-bit mono WAV")
        audio = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    # the audio is passed as samples: faster-whisper's own file decoder (PyAV)
    # breaks on some PyAV versions
    model = WhisperModel(os.environ.get("YT_ALIGN_MODEL", "base.en"), device="cpu", compute_type="int8")
    segments, _ = model.transcribe(audio, language="en", word_timestamps=True, beam_size=5, vad_filter=False)
    words = [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)}
             for seg in segments for w in (seg.words or []) if w.word.strip()]
    with open(out, "w", encoding="utf-8") as f:
        json.dump(words, f)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001 — any failure means "no alignment"
        print(f"align_words failed: {e}", file=sys.stderr)
        sys.exit(1)
