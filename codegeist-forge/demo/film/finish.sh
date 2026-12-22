#!/bin/bash
# Mux narration + ambient bed + burn captions onto the rendered film.
# usage: bash finish.sh <input.mp4> <output.mp4>
set -e
FILM=/Users/ikhaisoshuare/Documents/antigravity/epic-goodall/cordane-next/codegeist-forge/demo/film
FF=$(python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())")
# prefer homebrew ffmpeg for subtitles/libass if available
if /opt/homebrew/bin/ffmpeg -filters 2>/dev/null | grep -q "subtitles"; then FF=/opt/homebrew/bin/ffmpeg; fi
# imageio-ffmpeg has libass too
if ! $FF -filters 2>/dev/null | grep -q "subtitles"; then
  FF=$(python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())")
fi
IN="$1"; OUT="$2"
echo "using ffmpeg: $FF"

$FF -y -v error \
  -i "$IN" \
  -i "$FILM/audio/s1.wav" -i "$FILM/audio/s2.wav" -i "$FILM/audio/s3.wav" \
  -i "$FILM/audio/s4.wav" -i "$FILM/audio/s5.wav" -i "$FILM/audio/s6.wav" -i "$FILM/audio/s7.wav" \
  -i "$FILM/audio/bed.m4a" \
  -filter_complex "\
[1:a]adelay=0|0[a1];\
[2:a]adelay=4400|4400[a2];\
[3:a]adelay=9200|9200[a3];\
[4:a]adelay=14000|14000[a4];\
[5:a]adelay=25000|25000[a5];\
[6:a]adelay=35500|35500[a6];\
[7:a]adelay=41500|41500[a7];\
[8:a]volume=0.55[bed];\
[a1][a2][a3][a4][a5][a6][a7][bed]amix=inputs=8:normalize=0,alimiter=limit=0.92,\
loudnorm=I=-16:TP=-1.5:LRA=11[aout];\
[0:v]subtitles='$FILM/captions.srt':force_style='FontName=Inter,FontSize=17,PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BackColour=&H50000000,BorderStyle=1,Outline=1.2,Shadow=0,MarginV=42'[vout]" \
  -map "[vout]" -map "[aout]" \
  -c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p \
  -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
  -c:a aac -b:a 192k -movflags +faststart \
  "$OUT"

echo "final -> $OUT"
/opt/homebrew/bin/ffprobe -v error -show_entries format=duration,size -of default=noprint_wrappers=1 "$OUT"
