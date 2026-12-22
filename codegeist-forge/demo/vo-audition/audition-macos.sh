#!/bin/bash
# macOS `say` voice audition for Cordane narration.
# Same two lines for every voice so they're directly comparable.
# Target: 140 wpm (brief says 130-145).
set -e
OUT=/Users/ikhaisoshuare/Documents/antigravity/epic-goodall/cordane-next/codegeist-forge/demo/vo-audition/macos
mkdir -p "$OUT"
rm -f "$OUT"/*.wav

LINE1="A Jira issue can be marked Done while the contractual obligation it represents remains unproven. That's the gap Cordane is built to close."
LINE2="Here's an important distinction. Evidence that a control was designed is not the same as evidence that it operated. A policy can describe a quarterly review process. It cannot prove that the review was actually performed."

gen() { # gen <voice> <slug>
  say -v "$1" -r 140 -o "$OUT/$2-a.wav" "$LINE1" 2>/dev/null || true
  say -v "$1" -r 140 -o "$OUT/$2-b.wav" "$LINE2" 2>/dev/null || true
}

gen "Daniel"         "01-daniel-gb"
gen "Samantha"       "02-samantha-us"
gen "Fred"           "03-fred-us"
gen "Karen"          "04-karen-au"
gen "Moira"          "05-moira-ie"
gen "Reed"           "06-reed-us"
gen "Rishi"          "07-rishi-in"
gen "Tessa"          "08-tessa-za"
gen "Kathy"          "09-kathy-us"
gen "Junior"         "10-junior-us"

ls -la "$OUT" | grep wav | awk '{print $NF, $5}'
