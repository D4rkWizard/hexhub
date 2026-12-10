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
import ctypes.wintypes as wt
import time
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
ap.add_argument("--capture", default="")  # hier landet das Bild, wenn das Kalibrieren scheitert
args = ap.parse_args()
sys.path.insert(0, args.dir)

import chess  # noqa: E402
import numpy as np  # noqa: E402
import tkinter as tk  # noqa: E402

import schachhelfer as sh  # noqa: E402  (die Logik des eigentlichen Schach-Helfers)

sh.ARROW_COLOR = args.color  # Pfeil in der Farbe des Hexhub-Themes

TICK_MS = sh.TICK_MS
u32 = ctypes.windll.user32 if sys.platform == "win32" else None
if u32:
    u32.WindowFromPoint.argtypes = [wt.POINT]
    u32.WindowFromPoint.restype = wt.HWND
    u32.GetAncestor.argtypes = [wt.HWND, wt.UINT]
    u32.GetAncestor.restype = wt.HWND
    u32.GetForegroundWindow.restype = wt.HWND
    u32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
    u32.IsWindow.argtypes = [wt.HWND]
    u32.IsIconic.argtypes = [wt.HWND]
    u32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
    u32.SetForegroundWindow.argtypes = [wt.HWND]
    u32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
    u32.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
    u32.GetAsyncKeyState.restype = ctypes.c_short
    u32.GetSystemMetrics.restype = ctypes.c_int


def dragging_over(region):
    """True, solange die (primäre) Maustaste über dem Brett gedrückt ist – dann schwebt evtl. eine Figur."""
    if not u32 or not region:
        return False
    vk = 0x02 if u32.GetSystemMetrics(23) else 0x01  # SM_SWAPBUTTON: Tasten getauscht -> rechte Taste
    if not (u32.GetAsyncKeyState(vk) & 0x8000):
        return False
    p = wt.POINT()
    if not u32.GetCursorPos(ctypes.byref(p)):
        return False
    m = max(region["width"], region["height"]) * 0.1  # etwas Rand: Figuren lassen sich auch über den Rand ziehen
    return (region["left"] - m <= p.x <= region["left"] + region["width"] + m
            and region["top"] - m <= p.y <= region["top"] + region["height"] + m)


def center_of(region):
    return region["left"] + region["width"] // 2, region["top"] + region["height"] // 2


def window_at(x, y):
    """Oberstes Programmfenster an einem Bildschirmpunkt (durchklickbare Fenster wie der Pfeil zählen nicht)."""
    if not u32:
        return None
    h = u32.WindowFromPoint(wt.POINT(int(x), int(y)))
    return u32.GetAncestor(h, 2) if h else None  # GA_ROOT


def find_board(img):
    """Grenzen des Bretts in einem Bild: Pixel in einer der beiden häufigsten Farben (= Feldfarben)
    bilden das Brett. Liefert (links, oben, rechts, unten) oder None."""
    a = np.asarray(img.convert("RGB"), dtype=np.int32)
    q = (a // 16).reshape(-1, 3)
    keys, counts = np.unique(q[:, 0] * 256 + q[:, 1] * 16 + q[:, 2], return_counts=True)
    if len(keys) < 2:
        return None
    board = np.zeros(a.shape[:2], bool)
    for k in keys[np.argsort(-counts)[:2]]:
        col = np.array([(k // 256) * 16 + 8, ((k // 16) % 16) * 16 + 8, (k % 16) * 16 + 8])
        board |= np.linalg.norm(a - col, axis=-1) < 40
    rows, cols = np.where(board.mean(1) > 0.3)[0], np.where(board.mean(0) > 0.3)[0]
    if not len(rows) or not len(cols):
        return None
    return int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1


def window_title(h):
    if not u32 or not h:
        return ""
    buf = ctypes.create_unicode_buffer(300)
    u32.GetWindowTextW(h, buf, 300)
    return buf.value.strip()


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
        self.board_hwnd = None    # Fenster, in dem das Brett liegt (z. B. der Browser mit chess.com)
        self.covered_by = ""
        self.capture_at = 0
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
                "boardWindow": window_title(self.board_hwnd), "coveredBy": self.covered_by,
                "capture": self.capture_at,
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

    def board_covered(self):
        """Titel des Fensters, das gerade über dem Brett liegt – leer, wenn das Brett frei ist."""
        r = self.cfg.get("region")
        if not r or not self.board_hwnd or not u32 or not u32.IsWindow(self.board_hwnd):
            return ""
        top = window_at(*center_of(r))
        if not top or top == self.board_hwnd:
            return ""
        return window_title(top) or "einem anderen Fenster"

    def snap_region(self):
        """Rastet die Auswahl genau auf den Brettrand ein (ein paar Pixel daneben reichen sonst, dass
        die Figurenerkennung scheitert). Ändert nichts, wenn das Ergebnis nicht plausibel ist."""
        r = self.cfg.get("region")
        if not r:
            return False
        mon = self.sct.monitors[0]
        m = int(max(r["width"], r["height"]) * 0.04)
        left, top = max(mon["left"], r["left"] - m), max(mon["top"], r["top"] - m)
        right = min(mon["left"] + mon["width"], r["left"] + r["width"] + m)
        bottom = min(mon["top"] + mon["height"], r["top"] + r["height"] + m)
        try:
            shot = self.sct.grab({"left": left, "top": top, "width": right - left, "height": bottom - top})
            box = find_board(sh.Image.frombytes("RGB", shot.size, shot.rgb))
        except Exception:  # noqa: BLE001
            return False
        if not box:
            return False
        x0, y0, x1, y1 = box
        size = round(((x1 - x0) + (y1 - y0)) / 2)          # das Brett ist quadratisch
        cx, cy = left + (x0 + x1) / 2, top + (y0 + y1) / 2
        if not 0.85 <= size / max(r["width"], r["height"]) <= 1.1 or abs((x1 - x0) - (y1 - y0)) > size * 0.06:
            return False
        new = {"left": int(round(cx - size / 2)), "top": int(round(cy - size / 2)), "width": size, "height": size}
        if new == r:
            return False
        self.cfg["region"] = new
        sh.save_config(self.cfg)
        self.overlay.place(new)
        return True

    def raise_board(self):
        """Holt das Brett-Fenster nach vorne, ohne es zu aktivieren (geht auch aus dem Hintergrund)."""
        h = self.board_hwnd
        if not u32 or not h or not u32.IsWindow(h):
            return
        if u32.IsIconic(h):
            u32.ShowWindow(h, 4)  # SW_SHOWNOACTIVATE
        flags = 0x0001 | 0x0002 | 0x0010  # NOSIZE | NOMOVE | NOACTIVATE
        u32.SetWindowPos(h, wt.HWND(-1), 0, 0, 0, 0, flags)  # kurz ganz nach oben …
        u32.SetWindowPos(h, wt.HWND(-2), 0, 0, 0, 0, flags)  # … und wieder normal, bleibt aber vorne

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
                self.root.after(350, self.raise_board)
                self.root.after(750, self.do_calibrate)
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
        if not region:
            self.busy = None
            self.overlay.win.deiconify()
            self.restore_hub()
            self.hint()
            self.publish()
            return
        # was jetzt in der Brettmitte liegt, ist das Fenster mit dem Brett (Hexhub ist noch minimiert)
        self.board_hwnd = window_at(*center_of(region))
        self.cfg["region"] = region
        sh.save_config(self.cfg)
        self.overlay.place(region)
        self.reset(keep_flip=True)
        self.root.after(250, self.finish_region)   # erst wenn das Auswahlfenster ganz weg ist

    def finish_region(self):
        snapped = self.snap_region()
        self.busy = None
        self.overlay.win.deiconify()
        self.restore_hub()
        self.hint()
        if snapped:
            r = self.cfg["region"]
            self.msg = f"Auswahl genau auf das Brett eingerastet ({r['width']} × {r['height']} Pixel). " + self.msg
        self.publish()

    def do_calibrate(self):
        covered = self.board_covered()
        if not covered:
            self.snap_region()
        img = self.grab()
        try:
            occ, bright, feat = sh.analyze_board(img)
            tpl = sh.calibrate(occ, bright, feat)
        except ValueError as e:
            if covered:
                self.error = (f"Das Brett wird von „{covered}“ verdeckt. Schieb das Fenster zur Seite, "
                              "sodass das ganze Brett zu sehen ist, und kalibriere nochmal.")
            elif not self.board_hwnd:
                self.error = f"{e} Tipp: Brett neu auswählen, während das ganze Brett zu sehen ist."
            else:
                self.error = str(e)
            self.save_capture(img)
        else:
            self.capture_at = 0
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

    def save_capture(self, img):
        if not args.capture:
            return
        try:
            im = img.copy()
            im.thumbnail((640, 640))
            im.save(args.capture)
            self.capture_at = int(time.time() * 1000)
        except Exception:  # noqa: BLE001
            pass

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
        covered = self.board_covered()
        if covered != self.covered_by:
            self.covered_by = covered
            self.publish()
        if covered:
            return
        if dragging_over(self.cfg.get("region")):
            # eine gezogene Figur schwebt über den Feldern – erst nach dem Loslassen auswerten
            self.prev_obs = None
            self.same_count = 0
            return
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
