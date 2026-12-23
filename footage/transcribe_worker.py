"""Transcribe a 16 kHz mono WAV with faster-whisper and write segments + word timings as JSON.

Usage: python transcribe_worker.py IN.wav OUT.json [--model base] [--language en] [--device cpu]

Prints progress lines to stdout ("PROGRESS 0.42") and errors to stderr. Exit codes:
  0 ok, 2 faster-whisper is not installed, 3 anything else went wrong.

Output: {"language", "languageProbability", "duration", "model", "segments": [
  {"start","end","text","avgLogprob","noSpeechProb","compressionRatio","words":[{"w","start","end","p"}]}]}
"""
import argparse
import json
import sys


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("wav")
    ap.add_argument("out")
    ap.add_argument("--model", default="base")
    ap.add_argument("--language", default="")
    ap.add_argument("--device", default="cpu")
    args = ap.parse_args()

    try:
        from faster_whisper import WhisperModel
    except Exception as e:  # ImportError or a broken native lib
        print("faster-whisper is not available: %s" % e, file=sys.stderr)
        return 2

    try:
        compute = "int8" if args.device == "cpu" else "float16"
        model = WhisperModel(args.model, device=args.device, compute_type=compute)
        segments, info = model.transcribe(
            args.wav,
            language=args.language or None,
            word_timestamps=True,
            vad_filter=True,
            condition_on_previous_text=False,  # avoids runaway repetition across segments
        )
        total = float(getattr(info, "duration", 0) or 0)
        out = []
        for s in segments:
            out.append({
                "start": round(float(s.start), 3),
                "end": round(float(s.end), 3),
                "text": (s.text or "").strip(),
                "avgLogprob": round(float(s.avg_logprob), 4),
                "noSpeechProb": round(float(s.no_speech_prob), 4),
                "compressionRatio": round(float(s.compression_ratio), 3),
                "words": [
                    {"w": (w.word or "").strip(), "start": round(float(w.start), 3),
                     "end": round(float(w.end), 3), "p": round(float(w.probability), 3)}
                    for w in (s.words or [])
                ],
            })
            if total > 0:
                print("PROGRESS %.3f" % min(0.99, float(s.end) / total), flush=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump({
                "language": info.language,
                "languageProbability": round(float(info.language_probability), 3),
                "duration": total, "model": args.model, "segments": out,
            }, f)
        print("PROGRESS 1.0", flush=True)
        return 0
    except Exception as e:
        print("transcription failed: %s" % e, file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
