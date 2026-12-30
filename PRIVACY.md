# Informativa sulla privacy di Dawnset

Ultimo aggiornamento: 28 dicembre 2026

Dawnset è un programma per DJ che gira sul tuo computer. L'autore di Dawnset non raccoglie, non riceve e non conserva dati su di te o su come usi il programma: Dawnset non ha account, statistiche d'uso, pubblicità né segnalazioni automatiche degli errori.

Alcune funzioni, quando le usi, si collegano a servizi di altri. Questa informativa elenca quali sono, cosa ricevono e come spegnerle.


## 1. Cosa resta sul tuo computer

Libreria, playlist, hot cue, analisi dei brani, sessioni, registrazioni, mix, impostazioni, mappe dei controller e il registro degli errori restano sul tuo computer e non vengono mai inviati a nessuno da Dawnset.

Si trovano in:
- %APPDATA%\Dawnset: libreria, impostazioni, brani scaricati, registrazioni, registro (cartella log);
- %LOCALAPPDATA%\Dawnset: STEMS (motore e modelli) e strumenti come ffmpeg, se li installi.

Il registro degli errori contiene percorsi dei file (con il nome utente di Windows) e titoli dei brani. Se lo mandi a qualcuno per farti aiutare, lo scegli tu: Dawnset non lo invia da solo.


## 2. Cosa esce dal computer, e solo quando usi la funzione

Quando Dawnset si collega a un servizio, quel servizio riceve come minimo il tuo indirizzo IP e le informazioni tecniche di ogni collegamento a internet. Cosa ne fa lo decide il servizio, secondo la sua informativa sulla privacy, che trovi sul suo sito.

Audius (audius.co e i server della rete Audius)
- Quando: cerchi o suoni brani nella scheda Audius, apri una playlist di Audius, importi una playlist da un link di Audius.
- Cosa riceve: le parole che cerchi, i brani e le playlist che chiedi, il nome dell'app («Dawnset»), il tuo indirizzo IP.
- Il link alla licenza Open Music di Audius porta al sito audius.org.

Jamendo (jamendo.com)
- Quando: cerchi o scarichi brani da Jamendo.
- Cosa riceve: le parole che cerchi, i brani che scarichi, la tua chiave di Jamendo, il tuo indirizzo IP.
- La chiave è tua: la crei tu sul sito di Jamendo per sviluppatori e la inserisci in Audio e impostazioni. Resta sul tuo computer e va solo a Jamendo.

YouTube (youtube.com, immagini da ytimg.com; servizi di Google)
- Quando: cerchi o scarichi brani da YouTube.
- Cosa riceve: le parole che cerchi, i video che scarichi, il tuo indirizzo IP. Le ricerche e i download passano dal programma yt-dlp che scegli tu; le copertine dei risultati arrivano da ytimg.com.

Strumenti: ffmpeg (github.com)
- Quando: accetti di installare ffmpeg dalla finestra che lo propone.
- Cosa riceve GitHub: la richiesta di scaricare il file e il tuo indirizzo IP.

STEMS (separazione di voce, batteria, basso e resto)
- Quando: avvii tu l'installazione degli STEMS (dal pulsante STEMS di un deck o da Audio e impostazioni).
- Cosa riceve chi fornisce i file: la richiesta di scaricarli e il tuo indirizzo IP. I file arrivano da nuget.org (Python, Microsoft), download.pytorch.org (PyTorch), pypi.org (gli altri pacchetti Python) e, al primo uso, dai server di Meta (il modello di Demucs).
- La separazione dei brani avviene sul tuo computer: i brani non vengono mai inviati.

Aggiornamenti di Dawnset (github.com)
- Quando: a ogni avvio, se in Audio e impostazioni è acceso «Controlla gli aggiornamenti all'avvio» (lo è di partenza), oppure quando premi «Controlla ora».
- Cosa riceve GitHub: la richiesta dell'ultima versione pubblicata e il tuo indirizzo IP. Dawnset non scarica né installa niente senza che tu lo accetti.
- Per spegnerlo: Audio e impostazioni, togli il segno a «Controlla gli aggiornamenti all'avvio».

Pagine web
- I link alle pagine di Jamendo e Audius si aprono nel tuo browser, solo quando ci clicchi.


## 3. Cosa non esce mai

- Nessuna statistica d'uso e nessuna segnalazione automatica degli errori.
- Nessuna chiave o account dell'autore: ogni servizio che ne chiede una usa la tua.
- Il correttore ortografico è spento, così non vengono scaricati dizionari.
- I file della tua musica, le registrazioni e la libreria non vengono caricati da nessuna parte.
- Importare una playlist da un file CSV (Spotify, Apple Music, TIDAL, Deezer e altri tramite TuneMyMusic o Soundiiz) non manda niente a quei servizi: Dawnset legge solo il file.


## 4. Come cancellare tutto

1. Disinstalla Dawnset da Impostazioni di Windows, App.
2. Cancella le cartelle %APPDATA%\Dawnset e %LOCALAPPDATA%\Dawnset.

I dati che i servizi elencati sopra hanno ricevuto restano a loro: per quelli valgono la loro informativa e i diritti che ti riconoscono.


## 5. Chi è l'autore e come chiedere

Dawnset è software libero (licenza GNU GPL versione 2 o successiva), pubblicato dal suo autore con il nome utente GitHub demartinogiuseppe. Siccome l'autore non riceve dati, non ci sono dati tuoi da chiedere, correggere o cancellare presso di lui. Per domande su questa informativa usa la pagina del progetto su GitHub.

Se una versione futura cambierà cosa esce dal computer, questa informativa sarà aggiornata insieme al programma.
