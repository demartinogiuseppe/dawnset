// Passi dell'accoglienza al primo avvio (onboarding.js li mostra). Solo dati e controlli, senza interfaccia.
// Tour per chi è alle prime armi: ogni passo indica un comando vero (target); con check va avanti da solo quando lo
// stato dei deck dice che è fatto, senza aspettare il tasto Avanti. s = { A: { playing, sync, loaded }, B: {…}, xf: 0..1 }
import * as i18n from './i18n.js';

export const TOUR = [
  { id: 'playA', target: '#deck-A [data-a="play"]', title: i18n.t('Fai partire il primo brano'), text: i18n.t('Questo è il deck A, il primo giradischi. Premi PLAY: il brano parte e lo senti dalle casse.'), check: (s) => !!s.A.playing },
  { id: 'wave', target: '#wave-A', title: i18n.t('La forma d\'onda'), text: i18n.t('Qui vedi il brano che scorre: le parti alte sono quelle forti, le righe verticali sono i battiti. Ti aiuta a capire cosa sta per arrivare.') },
  { id: 'eq', target: '.mx-ch[data-ch="A"] .mx-knobs', title: i18n.t('Alti, medi e bassi'), text: i18n.t('Queste manopole sono l\'equalizzatore del deck A: HI (alti), MID (voci) e LOW (bassi). Prova a girare LOW verso sinistra: i bassi spariscono.') },
  { id: 'cue', target: '.pfl[data-ch="B"]', title: i18n.t('Ascolta in cuffia'), text: i18n.t('Con il tasto CUE ascolti un deck in cuffia prima che lo senta il pubblico. Se hai collegato le cuffie (Impostazioni), premilo sul deck B.') },
  { id: 'playB', target: '#deck-B [data-a="play"]', title: i18n.t('Fai partire il secondo brano'), text: i18n.t('Ora premi PLAY sul deck B. Il pubblico non lo sente ancora: il crossfader è tutto dalla parte di A.'), check: (s) => !!s.B.playing },
  { id: 'syncB', target: '#deck-B [data-a="sync"]', title: i18n.t('Metti i brani a tempo'), text: i18n.t('Premi SYNC sul deck B: Dawnset lo porta allo stesso tempo di A, battito su battito. È quello che i DJ fanno a orecchio.'), check: (s) => !!s.B.sync },
  { id: 'xfade', target: '.mx-xf', title: i18n.t('Il tuo primo mix'), text: i18n.t('Sposta piano il crossfader da A verso B. Senti il primo brano che sfuma nel secondo, senza fermare la musica: hai fatto il tuo primo mix!'), check: (s) => s.xf > 0.85 },
  { id: 'automix', target: '.am-btn', title: i18n.t('Quando vuoi una mano'), text: i18n.t('AUTOMIX mixa da solo i brani della playlist. Scegli Learning accanto e lo fa piano, spiegando ogni mossa: è un ottimo modo per imparare.') },
  { id: 'library', target: '#browser', title: i18n.t('La tua musica'), text: i18n.t('Qui c\'è la libreria. Trascina dentro i tuoi file o una cartella, oppure cerca brani gratuiti nella scheda Audius. Buon divertimento!') },
];

export const DJ_STEPS = ['audio', 'console', 'library', 'tools', 'ready'];

// coppie di brani per il primo mix: durata normale (2:30–7:00), stesso tempo (al massimo 3 BPM di differenza);
// prima le più vicine di tempo, a parità nell'ordine della classifica. Se un download fallisce si prova la successiva
export function pickPairs(tracks) {
  const ok = (tracks || []).filter((t) => t.bpm > 0 && t.duration >= 150 && t.duration <= 420);
  const out = [];
  for (let i = 0; i < ok.length; i++) {
    for (let j = i + 1; j < ok.length; j++) {
      const d = Math.abs(ok[i].bpm - ok[j].bpm);
      if (d <= 3) out.push({ d, pair: [ok[i], ok[j]] });
    }
  }
  return out.sort((a, b) => a.d - b.d).map((x) => x.pair);   // sort stabile: a parità resta l'ordine della classifica
}

export const pickPair = (tracks) => pickPairs(tracks)[0] || null;
