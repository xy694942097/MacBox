#!/usr/bin/env bash
# Generates original synthetic test media for MacBox's local mock server.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MEDIA="$ROOT/MockServer/media"
FFMPEG="${FFMPEG:-ffmpeg}"
mkdir -p "$MEDIA"

make_mp4() {
  local output="$1" duration="$2" source="$3" hue="$4"
  "$FFMPEG" -loglevel error -y \
    -f lavfi -i "${source}=size=640x360:rate=24:duration=${duration}" \
    -f lavfi -i "anullsrc=channel_layout=stereo:sample_rate=44100:duration=${duration}" \
    -vf "hue=h=${hue}" \
    -c:v libx264 -preset veryfast -profile:v main -level 3.1 -pix_fmt yuv420p -b:v 420k -maxrate 520k -bufsize 840k \
    -g 48 -keyint_min 48 -sc_threshold 0 \
    -c:a aac -b:a 64k -shortest -movflags +faststart \
    "$output"
}

echo "Generating MP4 fixtures..."
make_mp4 "$MEDIA/star_route_e1.mp4" 20 testsrc2 0
make_mp4 "$MEDIA/star_route_e2.mp4" 12 testsrc2 96
make_mp4 "$MEDIA/valley_signal.mp4" 10 smptebars 0

make_hls() {
  local mp4="$1" outdir="$2"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  "$FFMPEG" -loglevel error -y -i "$mp4" -c copy -hls_time 4 -hls_playlist_type vod \
    -hls_segment_filename "$outdir/seg_%03d.ts" "$outdir/index.m3u8"
}

echo "Generating HLS fixtures..."
make_hls "$MEDIA/star_route_e1.mp4" "$MEDIA/star_route_hls"
make_hls "$MEDIA/star_route_e2.mp4" "$MEDIA/star_route_hls_ep2"

# Placeholder bytes for an explicitly unsupported format (never fetched by MacBox).
printf 'FLV placeholder for unsupported-format UI test' > "$MEDIA/trailer.flv"

echo "Media fixtures ready in $MEDIA"
ls -lh "$MEDIA" | sed -n '1,14p'
