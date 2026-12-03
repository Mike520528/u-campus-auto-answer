#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
U校园听力题本地转写服务

用途：U校园的听力题只给音频、不给题干（页面上只有「1.」「2.」），
      所以必须先把音频转成文字，才能交给大模型答题。
      这个服务在本机跑，负责「下载音频 → ffmpeg 转 16k 单声道 → whisper 转写」。

接口：
  POST /transcribe   {"url": "https://...mp3"}  →  {"text": "...", "seconds": 77.8}
  GET  /health                                  →  {"ok": true, "model": "base.en"}

启动：
  python asr_server.py                 # 默认 base.en，端口 8765
  python asr_server.py --model small.en --port 8765

依赖：
  pip install faster-whisper
  ffmpeg 在 PATH 里，或设置 FFMPEG 环境变量
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np


def find_ffmpeg():
    for name in (os.environ.get("FFMPEG"), "ffmpeg", shutil.which("ffmpeg")):
        if not name:
            continue
        p = shutil.which(name) or (name if os.path.exists(name) else None)
        if p:
            return p
    # DSH 自带的 ffmpeg
    guess = os.path.expanduser(r"~\.dsh\tools\ffmpeg\bin\ffmpeg.exe")
    if os.path.exists(guess):
        return guess
    raise SystemExit("找不到 ffmpeg，请在 PATH 里装一个，或设置 FFMPEG 环境变量")


FFMPEG = None
MODEL = None
MODEL_NAME = "base.en"
LOCK = threading.Lock()


def load_model(name):
    from faster_whisper import WhisperModel

    root = os.path.expanduser(r"~\.dsh\models\whisper")
    os.makedirs(root, exist_ok=True)
    t0 = time.time()
    m = WhisperModel(name, device="cpu", compute_type="int8", download_root=root)
    print("[asr] 模型 %s 加载完成 %.1fs" % (name, time.time() - t0), flush=True)
    return m


def download(url, dest, timeout=60):
    """优先用 curl 下载：这个 CDN 对 Python 的 TLS 指纹会握手失败（SSL EOF），curl 正常。"""
    curl = shutil.which("curl")
    if curl:
        r = subprocess.run(
            [curl, "-sSL", "--max-time", str(timeout), "-o", dest, url],
            capture_output=True, text=True,
        )
        if r.returncode == 0 and os.path.getsize(dest) > 200:
            return os.path.getsize(dest)
        raise RuntimeError("curl 下载失败(%d): %s" % (r.returncode, (r.stderr or "").strip()[:200]))

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f)
    return os.path.getsize(dest)


def to_wav(src, dest):
    subprocess.run(
        [FFMPEG, "-y", "-loglevel", "error", "-i", src, "-ac", "1", "-ar", "16000", "-f", "wav", dest],
        check=True,
        timeout=120,
    )


def read_wav(path):
    with wave.open(path, "rb") as w:
        if w.getnchannels() != 1 or w.getframerate() != 16000:
            raise ValueError("wav 不是 16k 单声道")
        raw = w.readframes(w.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def transcribe_url(url):
    tmpdir = tempfile.mkdtemp(prefix="asr-")
    try:
        mp3 = os.path.join(tmpdir, "a.mp3")
        wav = os.path.join(tmpdir, "a.wav")
        size = download(url, mp3)
        to_wav(mp3, wav)
        audio = read_wav(wav)
        seconds = round(len(audio) / 16000.0, 2)
        with LOCK:  # faster-whisper 的模型实例不保证线程安全
            segs, info = MODEL.transcribe(audio, language="en", beam_size=5, vad_filter=True)
            text = " ".join(s.strip() for s in (x.text for x in segs) if s)
        return {"text": text, "seconds": seconds, "bytes": size}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        print("[asr] " + (fmt % args), flush=True)

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/health"):
            self._send(200, {"ok": True, "model": MODEL_NAME})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.startswith("/transcribe"):
            self._send(404, {"error": "not found"})
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(n) or b"{}")
            url = (payload.get("url") or "").strip()
            if not url.startswith(("http://", "https://")):
                self._send(400, {"error": "字段 url 必须是 http(s) 地址"})
                return
            t0 = time.time()
            out = transcribe_url(url)
            out["elapsed"] = round(time.time() - t0, 2)
            print("[asr] %s → %d 字 / %.1fs" % (url.split("/")[-1], len(out["text"]), out["elapsed"]), flush=True)
            self._send(200, out)
        except Exception as e:  # 转写失败要把原因原样带回去，方便在面板上看
            self._send(500, {"error": "%s: %s" % (type(e).__name__, e)})


def main():
    global FFMPEG, MODEL, MODEL_NAME
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="base.en", help="whisper 模型，如 base.en / small.en / medium.en")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()

    FFMPEG = find_ffmpeg()
    MODEL_NAME = args.model
    print("[asr] ffmpeg: %s" % FFMPEG, flush=True)
    MODEL = load_model(args.model)

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print("[asr] 监听 http://%s:%d  （Ctrl+C 停止）" % (args.host, args.port), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n[asr] 已停止", flush=True)


if __name__ == "__main__":
    main()
