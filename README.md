# LuxStage Desktop

Electron-Hülle um die Web-App (Mac, Windows). Träger für den Pult-Sync (OSC über TCP 3037 im Hauptprozess: `src/osc.js`, `src/eos-sync.js`: Patch und Gruppen; Brücke `window.luxstageDesktop.eos`). Tests: `npm test`.

- `npm install`, dann `npm start`
- Erster Start: Team-Name (`mein-theater` -> https://mein-theater.luxstage.app) oder volle URL (z. B. http://localhost:5173)
- Build: `npm run dist:mac` / `npm run dist:win`

- Offline-Datenstand: Die Web-App spiegelt ihren lokalen Stand (Offline-Bearbeitung) zusätzlich als Datei in `offline-mirror/` im Profilordner (`src/offline-mirror.js`, Brücke `window.luxstageDesktop.offlineMirror`). Ist der Browser-Speicher leer oder beschädigt, wird der Stand von dort zurückgeholt.
- Icon: `build/icon.png` (1024 px); electron-builder erzeugt daraus .icns/.ico
- CI: `.github/workflows/build.yml` baut bei Tag `v*` Mac (signiert + notarisiert, DMG und ZIP) und Windows (nur `.appx` für den Microsoft Store, kein Direktinstaller) und veröffentlicht das Release; manueller Lauf baut nur Artefakte. Mac-Secrets: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.

## Release und Stores (über das Cockpit)

Tags `v*` setzt nur das Cockpit (oder `python3 tools/luxstage.py desktop-release`), nie von Hand. Voraussetzung: Desktop-Repo ist committet.

- **Desktop macOS: Release + Einreichen** (`luxstage.py desktop-mac-komplett`): Release (nutzt den letzten Tag, wenn nichts Neues da ist), lokaler Mac-App-Store-Build (`npm run dist:mas`, Zertifikate im Schlüsselbund), Upload zu App Store Connect, Version anlegen und zur Prüfung einreichen.
- **Desktop Windows: Release + Einreichen** (`luxstage.py desktop-win-komplett`): Release, dann `.appx` des Tags im Microsoft Store zur Zertifizierung einreichen. Texte und Screenshots kommen von der letzten Veröffentlichung.
- Einzelschritte als eigene Knöpfe: Desktop-Release, Mac App Store bauen + hochladen, Mac App Store einreichen, Microsoft Store einreichen.
- Ein Schritt schlägt fehl: Der Ablauf bricht mit „✗ <Schritt>: <Meldung>“ ab, spätere Schritte laufen nicht. Danach den Einzelschritt erneut starten.
- Zugänge (App Store Connect, Partner Center) stehen in `cockpit-daten/zustand/stores.json` und `luxstage-app-ios/fastlane/.env`, nie im Repo.
- Windows gibt es nur über den Store. Auto-Update (`electron-updater`) läuft nur auf dem Mac außerhalb des Mac App Store.
