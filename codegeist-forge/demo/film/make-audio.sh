#!/bin/bash
# Cordane product film narration — espeak-ng, laid on scene offsets.
# Scene times from index.html SC table.
set -e
SKILL=/Users/ikhaisoshuare/.config/opencode/skills/record-verified-demo
FILM=/Users/ikhaisoshuare/Documents/antigravity/epic-goodall/cordane-next/codegeist-forge/demo/film
ESPEAK=/opt/homebrew/bin/espeak-ng
OUT=$FILM/audio
mkdir -p "$OUT"

# voice: en-us, rate 165 wpm (natural). Each line -> wav.
gen() { # gen <name> <text>
  $ESPEAK -v en-us -s 165 -w "$OUT/$1.wav" "$2" 2>/dev/null
}

gen s1 "Your Jira ticket says done. But did your team actually fulfill the contract?"
gen s2 "Task status is not contractual obligation."
gen s3 "Cordane is the contract control room for Jira."
gen s4 "Two active controls, all verified. One piece of evidence flagged stale automatically."
gen s5 "Clause eight point two changed from forty eight hours to twenty four. A human decides, never the machine."
gen s6 "Clause, obligation, control, evidence, receipt. Every claim traces to proof."
gen s7 "No contractual commitment fulfilled because Jira says done."

echo "wavs generated:"
ls -la "$OUT"/*.wav
