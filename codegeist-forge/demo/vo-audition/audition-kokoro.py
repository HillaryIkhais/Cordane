"""Kokoro neural TTS audition for Cordane narration.

Generates the same two test lines across candidate voices so they're
directly comparable. Zero-cost, fully local, no API keys.
"""
import sys
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

MODEL = "/private/var/folders/vq/dlbmp08n5rjctyppzlqmmdm40000gn/T/opencode/kokoro/kokoro-v1.0.onnx"
VOICES = "/private/var/folders/vq/dlbmp08n5rjctyppzlqmmdm40000gn/T/opencode/kokoro/voices-v1.0.bin"
OUT = "/Users/ikhaisoshuare/Documents/antigravity/epic-goodall/cordane-next/codegeist-forge/demo/vo-audition/kokoro"

LINE1 = ("A Jira issue can be marked Done while the contractual obligation "
         "it represents remains unproven. That's the gap Cordane is built to close.")
LINE2 = ("Here's an an important distinction. Evidence that a control was designed "
         "is not the same as evidence that it operated.")
# note: LINE2 kept short for audition speed

# (voice, speed) candidates — international English, mature register.
CANDIDATES = [
    ("am_michael", 1.0),   # deep US male
    ("am_michael", 0.92),  # slower, ~135 wpm
    ("bf_george", 1.0),    # British male
    ("bf_george", 0.92),
    ("am_fenrir", 1.0),    # assertive US male
    ("am_fenrir", 0.92),
    ("am_puck", 1.0),      # US male
    ("af_bella", 1.0),     # US female
    ("af_nicole", 1.0),    # US female
    ("bf_emma", 1.0),      # British female
]

def main():
    import os
    os.makedirs(OUT, exist_ok=True)
    k = Kokoro(MODEL, VOICES)
    for i, (voice, speed) in enumerate(CANDIDATES, 1):
        slug = f"{i:02d}-{voice}-s{speed}"
        for j, line in enumerate((LINE1, LINE2), 0):
            try:
                samples, sr = k.create(line, voice=voice, speed=speed, lang="en-us")
                sf.write(f"{OUT}/{slug}-{chr(97+j)}.wav", samples, sr)
                dur = len(samples) / sr
                wpm = len(line.split()) / (dur / 60)
                print(f"OK {slug}-{chr(97+j)}  {dur:.1f}s  ~{wpm:.0f} wpm", flush=True)
            except Exception as e:
                print(f"FAIL {slug}: {e}", flush=True)
    print("AUDITION DONE", flush=True)

if __name__ == "__main__":
    main()
