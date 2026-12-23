# FFmpeg / FFprobe distribution notice

MacBox starts FFmpeg and FFprobe as separate local child processes for MKV
metadata probing and stream-copy remuxing. It does not link their libraries into
Electron, does not use them to circumvent cloud-drive access controls, and never
re-encodes video or audio on this playback route.

## Pinned packages and binary provenance

- `ffmpeg-static@5.3.0`: GPL-3.0-or-later wrapper; binaries are installed from
  the project's `b6.1.1` release. The upstream project documents platform build
  provenance at <https://github.com/eugeneware/ffmpeg-static>. The macOS arm64
  binary currently reports FFmpeg 6.0 with `--enable-gpl`, `--enable-version3`
  and `--enable-nonfree`; the effective binary license is therefore GPL v3 (or
  later where applicable), not an LGPL-only build. MacBox itself is
  GPL-3.0-only. The complete FFmpeg license/readme shipped beside this notice
  describes the component licenses.
- `@ffprobe-installer/ffprobe@2.1.2`: platform packages from
  <https://github.com/SavageCore/node-ffprobe-installer>. Binary sources are
  linked from the official FFmpeg download page. The macOS arm64 package
  currently reports FFprobe n4.4.1; Windows uses the documented Gyan.dev build.

## Corresponding source and rebuild entry points

- FFmpeg source releases: <https://ffmpeg.org/download.html> and
  <https://ffmpeg.org/releases/> (including `ffmpeg-6.0.tar.xz`,
  `ffmpeg-6.1.1.tar.xz`, and `ffmpeg-4.4.1.tar.xz`). Use the exact version
  printed by the packaged binary's `-version` output for the corresponding
  source; that output also records its complete configure flags.
- ffmpeg-static binary release and install script:
  <https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1> and
  <https://github.com/eugeneware/ffmpeg-static>.
- FFprobe platform package source/build metadata:
  <https://github.com/SavageCore/node-ffprobe-installer>.
- Windows FFmpeg builds: <https://www.gyan.dev/ffmpeg/builds/>; macOS builds:
  <https://evermeet.cx/ffmpeg/> and <https://osxexperts.net/>; Linux builds:
  <https://johnvansickle.com/ffmpeg/>.

No binary is fetched at playback time. npm's locked dependency integrity and
the pinned package install scripts select the binary for the packaging host;
Windows and macOS packages must each be built on their own target platform.
