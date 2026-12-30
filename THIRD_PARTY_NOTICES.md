# Componenti di terze parti

Dawnset è distribuito con licenza GNU GPL versione 2 o successiva (file `LICENSE`). Contiene o usa i componenti qui sotto.

## Inclusi nel motore audio (`native/build/dawnset-audio.exe`)

**Signalsmith Stretch 1.4.0** (key lock: tempo e tonalità separati) — Copyright (c) 2022 Geraint Luff / Signalsmith Audio Ltd. — licenza MIT.
https://github.com/Signalsmith-Audio/signalsmith-stretch · sorgente in `native/third_party/signalsmith-stretch-1.4.0`.

**Signalsmith Linear 0.6.4** (FFT usata da Signalsmith Stretch) — Copyright (c) 2025 Signalsmith Audio — licenza MIT.
https://github.com/Signalsmith-Audio/linear · sorgente in `native/third_party/signalsmith-linear-0.6.4`.

Testo della licenza MIT, uguale per i due componenti (con i rispettivi copyright qui sopra):

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

**Freeverb** (riverbero del motore audio, `native/engine/engine.cpp`) — la struttura (filtri a pettine e passa-tutto) e i ritardi vengono da Freeverb di Jezar at Dreampoint (2000), distribuito come codice di pubblico dominio. Riscritto per Dawnset con 4 filtri a pettine e 2 passa-tutto per canale.

## Incluso nell'interfaccia

**Mappa della Hercules DJ Console Mk1** (`renderer/js/hid-mk1.js`) — ricavata dallo script `Hercules-DJ-Console-Mk1-hid-scripts.js` di **Mixxx**, di zestoi con modifiche di ewanuno — GNU GPL versione 2 o successiva. Modificata per Dawnset nel 2026. https://mixxx.org

## Inclusi nell'app installata

- **Electron** — Copyright Electron contributors, Copyright 2013-2020 GitHub Inc. — MIT. Le licenze di Electron e di Chromium sono nella cartella di installazione: `LICENSE.electron.txt` e `LICENSES.chromium.html`.
- **electron-updater** e **builder-util-runtime** — MIT. Con le loro dipendenze: argparse (Python-2.0), debug, fs-extra, graceful-fs (ISC), js-yaml, jsonfile, lazy-val, lodash.escaperegexp, lodash.isequal, ms, sax (BlueOak-1.0.0), semver (ISC), tiny-typed-emitter, universalify; MIT dove non indicato. I testi delle licenze sono nelle cartelle dei pacchetti, in `resources/app/node_modules`.

## Non inclusi: li installa l'utente, o Dawnset quando l'utente lo chiede

- **ffmpeg** — LGPL o GPL secondo la versione installata. https://ffmpeg.org · Se manca, `tools-install.js` scarica quando l'utente conferma la versione *essentials* di gyan.dev (GPL v3) da https://github.com/GyanD/codexffmpeg; la licenza resta accanto al programma.
- **yt-dlp** — Unlicense; l'eseguibile per Windows contiene anche componenti GPL v3 e altri. https://github.com/yt-dlp/yt-dlp · Dawnset non lo scarica e non lo aggiorna: usa solo quello che l'utente ha installato da sé e sceglie nelle impostazioni.
- **Demucs** (MIT), **PyTorch** (BSD a 3 clausole; la versione per schede NVIDIA contiene le librerie CUDA, con la licenza NVIDIA), **Python** (PSF) e le librerie di runtime di Microsoft Visual C++: li scarica `stems-install.js` da pytorch.org, pypi.org e nuget.org quando si installano gli STEMS. Il modello htdemucs arriva da Hugging Face. Le licenze sono nelle cartelle dei pacchetti, in `%LOCALAPPDATA%\Dawnset\stems-env`.
- **Mappe dei controller di Mixxx** — lette dal programma Mixxx, se è installato sul PC.
