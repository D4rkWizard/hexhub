'use strict';
// English texts of the chess module (keys = German UI text).
I18N.add('en', {
  'Schach': 'Chess', 'Schach-Helfer': 'Chess helper', 'Schach-Helfer mit Stockfish': 'Chess helper with Stockfish',
  'Helfer starten': 'Start helper', 'Helfer beenden': 'Stop helper', 'Schach-Helfer gestartet': 'Chess helper started',
  'Auf Lichess, Chess.com usw. ist Engine-Hilfe in Partien gegen Menschen verboten und führt zur Sperrung des Kontos. Nur für Analyse, Training und Partien gegen Bots verwenden.':
    'On Lichess, Chess.com etc. engine help in games against humans is forbidden and gets your account banned. Use it only for analysis, training and games against bots.',
  'Brett auswählen': 'Select board', 'Neu auswählen': 'Select again', 'Rechteck ziehen …': 'Drag a rectangle …',
  'Rechteck genau um die 64 Felder ziehen. Hexhub geht dafür kurz aus dem Weg.': 'Drag a rectangle exactly around the 64 squares. Hexhub gets out of the way for a moment.',
  'Kalibrieren': 'Calibrate', 'Neu kalibrieren': 'Calibrate again', 'Lese Brett …': 'Reading board …',
  'Dabei muss die Grundstellung zu sehen sein (neue Partie oder Analysebrett).': 'The starting position must be visible (new game or analysis board).',
  'Analyse': 'Analysis', 'Analyse starten': 'Start analysis', 'Analyse stoppen': 'Stop analysis',
  'Nach jedem Zug erscheint der Pfeil über dem Brett.': 'After every move the arrow appears over the board.',
  'Nur anzeigen, wenn ich am Zug bin': 'Only show when it is my move', 'Bedenkzeit': 'Think time',
  'Zugrecht wechseln': 'Switch side to move', 'Brett drehen': 'Flip board', 'Neu einlesen': 'Re-read',
  'Hexhub darf das Brett während der Analyse nicht verdecken. Kalibrierung und Einstellungen teilt sich Hexhub mit dem normalen Schach-Helfer (start.bat).':
    'Hexhub must not cover the board during the analysis. Calibration and settings are shared with the normal chess helper (start.bat).',
  'Bester Zug': 'Best move', 'Linie': 'Line', 'FEN': 'FEN', 'FEN kopieren': 'Copy FEN', 'FEN kopiert': 'FEN copied',
  'Partie beendet': 'Game over', 'Stellung ungültig': 'Invalid position', 'Gegner am Zug': 'Opponent to move',
  'Weiß am Zug': 'White to move', 'Schwarz am Zug': 'Black to move', 'Du spielst unten: Weiß': 'You play at the bottom: White', 'Du spielst unten: Schwarz': 'You play at the bottom: Black',
  'Der Helfer ist aus – oben „Helfer starten“.': 'The helper is off – "Start helper" at the top.',
  'Schritt 1: Brett auswählen.': 'Step 1: select the board.', 'Bereit. Analyse starten.': 'Ready. Start the analysis.',
  'Schritt 2: Grundstellung aufbauen (neue Partie / Analysebrett) und kalibrieren.': 'Step 2: set up the starting position (new game / analysis board) and calibrate.',
  'Ordner wählen …': 'Choose folder …', 'Öffnen': 'Open', 'gefunden': 'found', 'nicht gefunden': 'not found', 'Python-Umgebung fehlt': 'Python environment missing',
  'läuft': 'running', 'bereit': 'ready', 'aus': 'off',
  'Das hat der Helfer beim Kalibrieren gesehen': 'This is what the helper saw when calibrating',
  'Keine Grundstellung erkannt (Figuren/leere Felder nicht unterscheidbar). Ist der Ausschnitt genau auf das Brett gesetzt?': 'No starting position found (pieces and empty squares cannot be told apart). Is the selection exactly on the board?',
}, [
  [/^Das Brett wird von „(.+)“ verdeckt\. Schieb das Fenster zur Seite, sodass das ganze Brett zu sehen ist, und kalibriere nochmal\.$/, 'The board is covered by "$1". Move that window aside so the whole board is visible, and calibrate again.'],
  [/^Das Brett ist verdeckt von „(.+)“ – Fenster zur Seite schieben\.$/, 'The board is covered by "$1" – move that window aside.'],
  [/^(.+) Tipp: Brett neu auswählen, während das ganze Brett zu sehen ist\.$/, '$1 Tip: select the board again while the whole board is visible.'],
]);
