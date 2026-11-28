"""
Schach-Helfer in Hexhub
========================
Startet die Logik aus dem Ordner "Schach Bot" (schachhelfer.py: Bilderkennung, Partieverfolgung,
Stockfish, Pfeil-Overlay) ohne dessen Tk-Steuerfenster. Gesteuert wird stattdessen von Hexhub über
eine kleine lokale Schnittstelle (nur 127.0.0.1):

  GET  /state          aktueller Zustand als JSON
  POST /cmd {"cmd":…}  select | calibrate | start | stop | toggle_turn | flip | reread | set

Konfiguration und Kalibrierung teilt sich dieser Modus mit dem normalen Programm (config.json,
templates.npz im Schach-Bot-Ordner). schachhelfer.py selbst wird nicht verändert.

Aufruf: pythonw schachhelfer_hub.py --dir "<Schach-Bot-Ordner>" --port 47814 --parent <PID> --color "#b46cff"
"""
import argparse
import ctypes
import json
import os
import queue
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ap = argparse.ArgumentParser()
ap.add_argument("--dir", required=True)
ap.add_argument("--port", type=int, default=47814)
ap.add_argument("--parent", type=int, default=0)
ap.add_argument("--color", default="#b46cff")
args = ap.parse_args()
sys.path.insert(0, args.dir)

import chess  # noqa: E402
import numpy as np  # noqa: E402
import tkinter as tk  # noqa: E402

import schachhelfer as sh  # noqa: E402  (die Logik des eigentlichen Schach-Helfers)

sh.ARROW_COLOR = args.color  # Pfeil in der Farbe des Hexhub-Themes

TICK_MS = sh.TICK_MS
u32 = ctypes.windll.user32 if sys.platform == "win32" else None


class HubHelper:
    def __init__(self):
        self.root = tk.Tk()
        self.root.withdraw()  # kein eigenes Steuerfenster – das ist jetzt Hexhub
        self.cfg = sh.load_config()
        self.sct = sh.mss.mss()
        self.tpl = sh.load_templates()
        self.tracker = sh.Tracker()
        if self.tpl:
            self.tracker.flipped = self.tpl["flipped"]
        self.out_q = queue.Queue()
        self.cmd_q = queue.Queue()
        self.analyzer = None
        self.running = False
        self.prev_obs = None
        self.same_count = 0
        self.pending_unexplained = False
        self.last_result = None
        self.busy = None          # "select" / "calibrate" während der Bildschirm gebraucht wird
        self.hub_hwnd = None
        self.lock = threading.Lock()
        self.state = {}
        self.msg = ""
        self.error = ""
        self.best = None
        self.overlay = sh.Overlay(self.root)
        if self.cfg.get("region"):
            self.overlay.place(self.cfg["region"])
        self.hint()
        self.publish()
        self.root.after(TICK_MS, self.tick)
        self.root.after(60, self.poll)
        self.root.after(2000, self.watch_parent)

    # ---------- Zustand für Hexhub ----------
    def publish(self):
        b = self.tracker.board
        best = None
        res = self.last_result
        if res and b is not None and res[0] == b.fen() and self.running:
            fen, move, score, pv = res
            if move is not None:
                my = chess.BLACK if self.tracker.flipped else chess.WHITE
                pov = score.white() if score is not None else None
                best = {
                    "uci": move.uci(), "san": b.san(move),
                    "show": not (self.cfg.get("only_mine", True) and b.turn != my),
                    "eval": sh.format_score(score),
                    "cp": (pov.score(mate_score=10000) if pov is not None else None),
                    "mate": (pov.mate() if pov is not None and pov.is_mate() else None),
                    "line": b.variation_san(pv) if pv else "",
                }
        with self.lock:
            self.state = {
                "ok": True, "running": self.running, "busy": self.busy,
                "region": bool(self.cfg.get("region")), "calibrated": bool(self.tpl),
                "flipped": bool(self.tracker.flipped), "engine": bool(self.analyzer),
                "fen": b.fen() if b is not None else None,
                "valid": bool(b is not None and b.is_valid()),
                "over": bool(b is not None and b.is_valid() and b.is_game_over()),
                "turn": (None if b is None else ("w" if b.turn == chess.WHITE else "b")),
                "best": best, "message": self.msg, "error": self.error,
                "onlyMine": bool(self.cfg.get("only_mine", True)), "think": float(self.cfg.get("think", 1.0)),
                "overlayHidden": bool(self.overlay.excluded),
            }

    def hint(self):
        if not self.cfg.get("region"):
            self.msg = "Schritt 1: Brett auswählen."
        elif not self.tpl:
            self.msg = "Schritt 2: Grundstellung aufbauen (neue Partie / Analysebrett) und kalibrieren."
        elif not self.running:
            self.msg = "Bereit. Analyse starten."

    # ---------- Hexhub-Fenster kurz wegräumen, damit es das Brett nicht verdeckt ----------
    def hide_hub(self):
        if u32:
            self.hub_hwnd = u32.GetForegroundWindow()
            if self.hub_hwnd:
                u32.ShowWindow(self.hub_hwnd, 6)  # SW_MINIMIZE

    def restore_hub(self):
        if u32 and self.hub_hwnd:
            u32.ShowWindow(self.hub_hwnd, 9)  # SW_RESTORE
            u32.SetForegroundWindow(self.hub_hwnd)
        self.hub_hwnd = None

    # ---------- Befehle ----------
    def handle(self, c):
        cmd = c.get("cmd")
        self.error = ""
        if self.busy:
            self.error = "Bitte warten – Bildschirm wird gerade benutzt."
        elif cmd == "select":
            self.busy = "select"
            self.overlay.win.withdraw()
            self.hide_hub()
            self.root.after(450, lambda: sh.RegionSelector(self.root, self.on_region))
        elif cmd == "calibrate":
            if not self.cfg.get("region"):
                self.error = "Bitte zuerst das Brett auswählen."
            else:
                self.busy = "calibrate"
                self.hide_hub()
                self.root.after(450, self.do_calibrate)
        elif cmd == "start":
            self.start()
        elif cmd == "stop":
            self.running = False
            self.overlay.clear()
            self.hint()
        elif cmd == "toggle_turn":
            self.tracker.toggle_turn()
            self.on_position()
        elif cmd == "flip":
            self.tracker.flipped = not self.tracker.flipped
            self.reset(keep_flip=True)
        elif cmd == "reread":
            self.reset(keep_flip=True)
        elif cmd == "set":
            if "onlyMine" in c:
                self.cfg["only_mine"] = bool(c["onlyMine"])
            if "think" in c:
                self.cfg["think"] = max(0.2, min(5.0, float(c["think"])))
            sh.save_config(self.cfg)
            self.redraw()
        self.publish()

    def on_region(self, region):
        self.busy = None
        self.overlay.win.deiconify()
        self.restore_hub()
        if region:
            self.cfg["region"] = region
            sh.save_config(self.cfg)
            self.overlay.place(region)
            self.reset(keep_flip=True)
        self.hint()
        self.publish()

    def do_calibrate(self):
        try:
            occ, bright, feat = sh.analyze_board(self.grab())
            tpl = sh.calibrate(occ, bright, feat)
        except ValueError as e:
            self.error = str(e)
        else:
            self.tpl = tpl
            sh.save_templates(tpl)
            self.reset(keep_flip=True)
            self.tracker.flipped = tpl["flipped"]
            self.tracker.board = chess.Board()
            self.msg = f"Kalibriert. Du spielst unten: {'Schwarz' if tpl['flipped'] else 'Weiß'}."
            self.on_position()
        self.busy = None
        self.restore_hub()
        self.publish()

    def start(self):
        if not self.cfg.get("region") or not self.tpl:
            self.hint()
            self.error = "Erst Brett auswählen und kalibrieren."
            return
        if not self.analyzer:
            path = sh.find_stockfish(self.cfg)
            if not path:
                self.error = "stockfish.exe wurde im Schach-Bot-Ordner nicht gefunden."
                return
            try:
                self.analyzer = sh.Analyzer(path, self.out_q)
                self.analyzer.start()
            except Exception as e:  # noqa: BLE001
                self.error = f"Stockfish konnte nicht gestartet werden: {e}"
                self.analyzer = None
                return
            self.cfg["stockfish"] = path
            sh.save_config(self.cfg)
        self.running = True
        self.prev_obs = None
        self.on_position()

    def reset(self, keep_flip=False):
        self.tracker.board = None
        self.prev_obs = None
        self.same_count = 0
        self.last_result = None
        self.overlay.clear()

    # ---------- Bildschirm + Partie (wie im Original) ----------
    def grab(self):
        r = self.cfg["region"]
        hide = not self.overlay.excluded
        if hide:
            self.overlay.set_hidden(True)
            self.overlay.win.update()
        shot = self.sct.grab(r)
        if hide:
            self.overlay.set_hidden(False)
        return sh.Image.frombytes("RGB", shot.size, shot.rgb)

    def tick(self):
        if self.running and not self.busy:
            try:
                self.step()
            except Exception as e:  # noqa: BLE001
                self.error = f"Fehler: {e}"
                self.publish()
        self.root.after(TICK_MS, self.tick)

    def step(self):
        occ, bright, feat = sh.analyze_board(self.grab())
        obs = sh.observe(occ, bright, self.tpl)
        if self.prev_obs is None or not np.array_equal(obs, self.prev_obs):
            self.prev_obs = obs
            self.same_count = 1
            return
        self.same_count += 1
        my = chess.BLACK if self.tracker.flipped else chess.WHITE
        if self.same_count == 2:
            res = self.tracker.update(obs, sh.type_distances(feat, self.tpl), my)
            self.pending_unexplained = res == "unexplained"
            if res in ("move", "reset", "full"):
                self.on_position()
        elif self.same_count == 6 and self.pending_unexplained:
            self.pending_unexplained = False
            self.tracker.full(obs, sh.type_distances(feat, self.tpl), my)
            self.on_position()

    def on_position(self):
        b = self.tracker.board
        self.overlay.clear()
        self.last_result = None
        if b is not None:
            turn = "Weiß" if b.turn == chess.WHITE else "Schwarz"
            self.msg = f"{self.tracker.last_info or 'Stellung'} · {turn} am Zug"
            if not b.is_valid():
                self.msg = "Erkannte Stellung ist ungültig – „Neu einlesen“ oder neu kalibrieren."
            elif not b.is_game_over() and self.running and self.analyzer:
                self.analyzer.submit(b, float(self.cfg.get("think", 1.0)))
        self.publish()

    def poll(self):
        while True:
            try:
                self.handle(self.cmd_q.get_nowait())
            except queue.Empty:
                break
        try:
            while True:
                msg = self.out_q.get_nowait()
                if msg[0] == "error":
                    self.error = f"Stockfish-Fehler: {msg[1]}"
                    continue
                _, fen, move, score, pv = msg
                b = self.tracker.board
                if b is None or b.fen() != fen:
                    continue
                self.last_result = (fen, move, score, pv)
                self.redraw()
        except queue.Empty:
            pass
        self.root.after(60, self.poll)

    def redraw(self):
        res, b = self.last_result, self.tracker.board
        if not res or b is None or res[0] != b.fen() or not self.running or res[1] is None:
            self.publish()
            return
        my = chess.BLACK if self.tracker.flipped else chess.WHITE
        if self.cfg.get("only_mine", True) and b.turn != my:
            self.overlay.clear()
        else:
            self.overlay.show_move(res[1], self.tracker.flipped)
        self.publish()

    # ---------- Ende, wenn Hexhub weg ist ----------
    def watch_parent(self):
        if args.parent and sys.platform == "win32":
            k32 = ctypes.windll.kernel32
            h = k32.OpenProcess(0x00100000, False, args.parent)  # SYNCHRONIZE
            gone = not h or k32.WaitForSingleObject(h, 0) == 0
            if h:
                k32.CloseHandle(h)
            if gone:
                self.quit()
                return
        self.root.after(2000, self.watch_parent)

    def quit(self):
        # settings are saved when they change – nothing to write here
        if self.analyzer:
            self.analyzer.stop()
        try:
            server.shutdown()
        except Exception:
            pass
        self.root.destroy()


app = None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost") and not self.headers.get("Origin")

    def do_GET(self):
        if not self.local():
            return self.reply(403, {"error": "forbidden"})
        if self.path == "/state":
            with app.lock:
                return self.reply(200, app.state)
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if not self.local():
            return self.reply(403, {"error": "forbidden"})
        if self.path != "/cmd":
            return self.reply(404, {"error": "not found"})
        try:
            n = min(int(self.headers.get("Content-Length") or 0), 10000)
            c = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self.reply(400, {"error": "ungültig"})
        if c.get("cmd") == "quit":
            app.root.after(0, app.quit)
            return self.reply(200, {"ok": True})
        app.cmd_q.put(c)
        self.reply(200, {"ok": True})


if __name__ == "__main__":
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass
    app = HubHelper()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    app.root.mainloop()
