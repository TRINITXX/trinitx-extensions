"""Download a video (or take a local file) and transcribe it locally with
faster-whisper, for the x-open-in-claude module: the Claude session that
judges a tweet runs it on each video of the tweet.

Usage: python tools/transcribe-video.py <video url or file> <output dir> [name]

Writes <output dir>/<name>.mp4 (when given a url), <name>.txt (the
transcript, one line per segment with its start time) and 4 still frames
<name>-frame-<n>.jpg spread over the video (for a video without speech),
then prints the transcript's path. Runs on the GPU (large-v3-turbo, float16) and falls back
to the CPU (small, int8) when CUDA is missing. Needs the `python` that has
faster-whisper installed (on Alexis' PC, the one first on the PATH).
"""

import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

# Plain downloads only: the tweet's video variants are direct mp4 files on
# video.twimg.com, and nothing else should ever be fetched by this script.
ALLOWED_PREFIXES = ("https://video.twimg.com/",)
MAX_BYTES = 2 * 1024 * 1024 * 1024


def download(url: str, target: Path) -> None:
    if not url.startswith(ALLOWED_PREFIXES):
        sys.exit(f"Refused url (only {', '.join(ALLOWED_PREFIXES)}): {url}")
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=60) as response, open(target, "wb") as out:
        written = 0
        while chunk := response.read(1 << 20):
            written += len(chunk)
            if written > MAX_BYTES:
                sys.exit("Video too big (over 2 GB)")
            out.write(chunk)


def stamp(seconds: float) -> str:
    minutes, secs = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes:02d}:{secs:02d}"


def extract_frames(video: Path, duration: float, out_dir: Path, name: str) -> None:
    """4 frames at 1/5, 2/5, 3/5 and 4/5 of the video; skipped without ffmpeg."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or duration <= 0:
        return
    for n in range(1, 5):
        frame = out_dir / f"{name}-frame-{n}.jpg"
        subprocess.run(
            [ffmpeg, "-loglevel", "error", "-y", "-ss", f"{duration * n / 5:.2f}", "-i", str(video),
             "-frames:v", "1", "-vf", "scale=960:-2", str(frame)],
            check=False,
            timeout=60,
        )


def probe(video: Path) -> tuple[float, bool]:
    """The video's duration in seconds and whether it has a sound track."""
    import av  # installed with faster-whisper

    with av.open(str(video)) as container:
        duration = container.duration / 1_000_000 if container.duration else 0.0
        return duration, bool(container.streams.audio)


def is_gpu_error(error: Exception) -> bool:
    text = str(error).lower()
    return any(word in text for word in ("cuda", "cublas", "cudnn", "gpu", "out of memory"))


def transcribe(video: Path) -> tuple[list[str], str]:
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("faster-whisper is missing from this python: run it with the python that has it")
    try:
        model = WhisperModel("large-v3-turbo", device="cuda", compute_type="float16")
        segments, info = model.transcribe(str(video), vad_filter=True)
        segments = list(segments)
    except Exception as error:
        # Only a GPU failure falls back to the CPU; any other error is real.
        if not is_gpu_error(error):
            raise
        print(f"GPU unavailable ({error}), falling back to the CPU", file=sys.stderr)
        model = WhisperModel("small", device="cpu", compute_type="int8")
        segments, info = model.transcribe(str(video), vad_filter=True)
        segments = list(segments)
    lines = [f"[{stamp(s.start)}] {s.text.strip()}" for s in segments if s.text.strip()]
    return lines, info.language


def main() -> None:
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    source, out_dir = sys.argv[1], Path(sys.argv[2])
    name = sys.argv[3] if len(sys.argv) > 3 else "video"
    out_dir.mkdir(parents=True, exist_ok=True)
    if source.startswith(("http://", "https://")):
        video = out_dir / f"{name}.mp4"
        download(source, video)
    else:
        video = Path(source)
    # Frames first: a screen recording without sound still gets them.
    duration, has_audio = probe(video)
    extract_frames(video, duration, out_dir, name)
    transcript = out_dir / f"{name}.txt"
    if not has_audio:
        transcript.write_text("Aucune piste audio : regarder les images de la vidéo.\n", encoding="utf-8")
    else:
        lines, language = transcribe(video)
        header = f"Langue détectée : {language}\n" if lines else "Aucune parole détectée.\n"
        transcript.write_text(header + "\n".join(lines) + "\n", encoding="utf-8")
    print(transcript)


if __name__ == "__main__":
    main()
