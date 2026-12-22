#!/usr/bin/env python3
"""Generate final Cordane narration using kokoro TTS.

Exact 8-scene script from the Codegeist demo brief:
Scene 1: Done does not mean proven hook
Scene 2: Problem statement
Scene 3: Product reveal
Scene 4: Control Room stats
Scene 5: Amendment impact
Scene 6: Evidence chain
Scene 7: Closing statement
Scene 8: End card
"""

import os
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

MODEL = "/private/var/folders/vq/dlbmp08n5rjctyppzlqmmdm40000gn/T/opencode/kokoro/kokoro-v1.0.onnx"
VOICES = "/private/var/folders/vq/dlbmp08n5rjctyppzlqmmdm40000gn/T/opencode/kokoro/voices-v1.0.bin"
OUT = "/Users/ikhaisoshuare/Documents/antigravity/epic-goodall/cordane-next/codegeist-forge/demo/film/audio"
os.makedirs(OUT, exist_ok=True)

# Voice selection: am_michael at speed 0.92 = ~138 wpm (target 130-145)
VOICE = "am_michael"
SPEED = 0.92

LINES = [
    # Scene 1 — hook
    "A Jira issue can be marked Done while the contractual obligation it represents remains unproven. That's the gap Cordane is built to close.",
    # Scene 2 — problem
    "Task status is not contractual obligation.",
    # Scene 3 — product reveal
    "Cordane is the contract control room for Jira.",
    # Scene 4 — control room stats
    "Two active controls, all verified. One piece of evidence flagged stale automatically.",
    # Scene 5 — amendment impact
    "Here's a clause 8.2 changed from 48 hours to 24 hours. A human decides, never the machine.",
    # Scene 6 — evidence chain
    "Clause, obligation, control, evidence, receipt. Every claim traces to proof.",
    # Scene 7 — closing statement
    "No contractual commitment fulfilled because Jira says done.",
    # Scene 8 — end card
    "Cordane: the contract changed. Did the work?",
]

NAMES = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]

def main():
    k = Kokoro(MODEL, VOICES)
    for name, text in zip(NAMES, LINES):
        samples, sr = k.create(text, voice=VOICE, speed=SPEED, lang="en-us")
        sf.write(f"{OUT}/{name}.wav", samples, sr)
        dur = len(samples) / sr
        wpm = len(text.split()) / (dur / 60) if dur > 0 else 0
        print(f"OK {name}: {dur:.2f}s, ~{wpm:.0f} wpm", flush=True)
    print("NARRATION DONE", flush=True)

if __name__ == "__main__":
    main()