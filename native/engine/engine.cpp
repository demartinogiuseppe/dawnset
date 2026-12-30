// Dawnset audio engine: motore audio nativo a bassa latenza (WASAPI esclusivo, periodo minimo).
// Riceve comandi testuali su stdin (una riga per comando) e scrive su stdout lo stato (righe "S ...")
// ogni 10 ms e gli eventi (righe "E ...").
//
// Contiene: due deck (velocità variabile, loop al campione, scratch, key lock con Signalsmith Stretch),
// mixer (trim, EQ 3 bande, filtro, effetti, fader, crossfader), master con limiter, cuffia (sulla stessa
// scheda in modalità split o su una seconda scheda), sampler a 16 pad con effetti (eco, riverbero, filtro), registrazione del master in WAV,
// STEMS (voce / strumenti / basso / batteria di ogni deck a volume separato) e sequencer ritmico a 16 passi.
#define NOMINMAX
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <avrt.h>
#include <timeapi.h>
#include <fcntl.h>
#include <io.h>
#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <xmmintrin.h>
#include "dsp.h"
#include "signalsmith-stretch.h"   // Signalsmith Stretch (MIT): tempo e tonalità separati

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "avrt.lib")
#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "user32.lib")


// ---------------------------------------------------------------- uscita testuale
static std::mutex g_outMx;
static void emit(const char* fmt, ...) {
  std::lock_guard<std::mutex> lk(g_outMx);
  va_list ap; va_start(ap, fmt); vfprintf(stdout, fmt, ap); va_end(ap);
  fputc('\n', stdout); fflush(stdout);
}
static std::string toUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string s(n, 0); WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &s[0], n, nullptr, nullptr); return s;
}
static std::wstring toWide(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
  std::wstring w(n, 0); MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &w[0], n); return w;
}
static std::string jsonEsc(const std::string& s) {
  std::string o; for (char c : s) { if (c == '"' || c == '\\') { o += '\\'; o += c; } else if ((unsigned char)c < 32) o += ' '; else o += c; } return o;
}

// ---------------------------------------------------------------- brani e campioni
struct Track {
  std::vector<float> pcm;   // stereo interleaved
  int64_t frames = 0;
  double sr = 48000;
};
static std::shared_ptr<Track> loadPcm(const std::string& path, double sr) {
  FILE* f = _wfopen(toWide(path).c_str(), L"rb");
  if (!f) return nullptr;
  _fseeki64(f, 0, SEEK_END); int64_t bytes = _ftelli64(f); _fseeki64(f, 0, SEEK_SET);
  auto t = std::make_shared<Track>();
  t->frames = bytes / 8; t->sr = sr; t->pcm.resize((size_t)t->frames * 2);
  size_t got = fread(t->pcm.data(), sizeof(float), t->pcm.size(), f);
  fclose(f);
  t->frames = (int64_t)got / 2;
  return t;
}

// ---------------------------------------------------------------- STEMS
// Le parti separate (Demucs) di un brano: voce, basso, batteria in int16, 6 canali interleaved, stessi frame
// del brano. La quarta parte, INST (strumenti), è il resto: brano − voce − basso − batteria. Con tutte le parti
// accese si legge il brano originale così com'è.
enum { STEM_VOCAL, STEM_INST, STEM_BASS, STEM_DRUMS, STEM_N };
struct Stems {
  std::vector<int16_t> s;
  int64_t frames = 0;
};
static std::shared_ptr<Stems> loadStems(const std::string& path) {
  FILE* f = _wfopen(toWide(path).c_str(), L"rb");
  if (!f) return nullptr;
  _fseeki64(f, 0, SEEK_END); int64_t bytes = _ftelli64(f); _fseeki64(f, 0, SEEK_SET);
  auto st = std::make_shared<Stems>();
  st->frames = bytes / 12; st->s.resize((size_t)st->frames * 6);
  size_t got = fread(st->s.data(), sizeof(int16_t), st->s.size(), f);
  fclose(f);
  st->frames = (int64_t)got / 6;
  return st;
}
// volumi delle 4 parti con una rampa (~15 ms, niente click); a 1 tutte e quattro si legge il brano diretto
struct StemGain {
  float g[STEM_N] = {1, 1, 1, 1};
  float k = 0.0015f;
  bool flat = true;
  void init(double sr) { k = (float)(1 - std::exp(-1000.0 / (15.0 * sr))); }
  inline void step(const std::atomic<float>* T) {
    flat = true;
    for (int i = 0; i < STEM_N; i++) {
      const float t = T[i].load(std::memory_order_relaxed);
      g[i] += (t - g[i]) * k;
      if (std::abs(t - g[i]) < 1e-4f) g[i] = t;
      if (g[i] != 1.f) flat = false;
    }
  }
  // campione k, canale c del brano rimescolato
  inline float at(const float* pcm, const Stems* st, int64_t k, int c) const {
    if (flat || !st) return pcm[k * 2 + c];
    return mix(g, pcm, st, k, c);
  }
  // le parti con i volumi G
  static inline float mix(const float* G, const float* pcm, const Stems* st, int64_t k, int c) {
    const float m = pcm[k * 2 + c];
    if (k >= st->frames) return m * G[STEM_INST];
    const int16_t* p = &st->s[(size_t)k * 6];
    constexpr float q = 1.f / 32768;
    const float v = p[c] * q, b = p[2 + c] * q, d = p[4 + c] * q;
    const float gi = G[STEM_INST];
    return gi * m + (G[STEM_VOCAL] - gi) * v + (G[STEM_BASS] - gi) * b + (G[STEM_DRUMS] - gi) * d;
  }
  // volumi per separare le parti con un effetto (bit di mask) dalle altre: bus < 0 = le altre insieme, altrimenti solo quella
  inline void split(int mask, int bus, float* G) const {
    for (int i = 0; i < STEM_N; i++) G[i] = (bus < 0 ? !(mask >> i & 1) : i == bus) ? g[i] : 0.f;
  }
};

// ---------------------------------------------------------------- key lock (Signalsmith Stretch in un thread)
// Il thread produce in anticipo ~20 ms di audio stirato; ogni campione porta la posizione nel brano a cui
// corrisponde, così il deck sa sempre con precisione cosa sta suonando (sync, video, forme d'onda).
// w: le parti con un effetto (sinistra e destra di VOCAL, INST, BASS, DRUMS), stirate a fianco del resto.
struct StretchFrame { float l, r; double pos; uint32_t epoch; float w[STEM_N * 2]; };

struct Stretch {
  static constexpr size_t FILL = 2048;   // ~43 ms di audio stirato pronto in anticipo
  Spsc<StretchFrame> ring{16384};
  std::atomic<uint32_t> epoch{0};
  std::atomic<double> startPos{0};     // frame del brano da cui parte l'epoca corrente
  std::atomic<bool> active{false};
  std::atomic<double> rate{1};         // frame del brano per frame d'uscita (velocità × rapporto di frequenza)
  std::atomic<double> pitch{1};
  std::atomic<int> mask{0};            // parti con un effetto: escono da sole, non mescolate (vale per l'epoca corrente)
  std::atomic<bool> loopOn{false};
  std::atomic<double> loopIn{0}, loopOut{0};
  std::mutex trkMx;
  std::shared_ptr<Track> trk;
  std::shared_ptr<Stems> stems;
  const std::atomic<float>* stemT = nullptr;   // volumi delle parti voluti (del deck)
  std::atomic<bool> quit{false};
  std::thread th;

  void setTrack(std::shared_ptr<Track> t) { std::lock_guard<std::mutex> lk(trkMx); trk = std::move(t); stems = nullptr; }
  void setStems(std::shared_ptr<Stems> s) { std::lock_guard<std::mutex> lk(trkMx); stems = std::move(s); }
  void start() { quit = false; th = std::thread([this] { run(); }); }
  void stop() { quit = true; if (th.joinable()) th.join(); }

  void run() {
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
    _mm_setcsr(_mm_getcsr() | 0x8040);   // flush-to-zero: le code che si spengono nelle FFT non rallentano il thread
    signalsmith::stretch::SignalsmithStretch<float> ss;
    double ssSr = 0, ssPitch = 0;
    uint32_t cur = UINT32_MAX;
    double feedPos = 0, outPos = 0, inAcc = 0;
    int64_t discard = 0;
    constexpr int CH = 2 + STEM_N * 2;
    constexpr int BLOCK = 512;            // campioni d'uscita per ogni chiamata
    std::vector<float> in[CH], out[CH];
    for (int c = 0; c < CH; c++) out[c].resize(BLOCK);
    int msk = 0, nb = 0, chans = 0, bus[STEM_N];    // parti a sé: quali e quante
    StemGain sg;
    // n frame del brano da feedPos nei buffer d'ingresso: tutto insieme, o le parti con un effetto a fianco del resto
    auto feed = [&](int n, const Track* t, const Stems* sp) {
      const bool lo = loopOn.load(); const double li = loopIn.load(), lout = loopOut.load();
      for (int i = 0; i < n; i++) {
        int64_t k = (int64_t)std::floor(feedPos);
        bool ok = k >= 0 && k < t->frames;
        if (sp && stemT) sg.step(stemT);
        if (!nb || !sp || !ok) {
          for (int c = 0; c < 2; c++) in[c][i] = ok ? sg.at(t->pcm.data(), sp, k, c) : 0.f;
          for (int c = 2; c < chans; c++) in[c][i] = 0.f;
        } else {
          for (int b = -1; b < nb; b++) {
            float G[STEM_N]; sg.split(msk, b < 0 ? -1 : bus[b], G);
            for (int c = 0; c < 2; c++) in[(b + 1) * 2 + c][i] = StemGain::mix(G, t->pcm.data(), sp, k, c);
          }
        }
        feedPos += 1;
        if (lo && lout > li && feedPos >= lout) feedPos -= (lout - li);
      }
    };
    while (!quit) {
      std::shared_ptr<Track> t;
      std::shared_ptr<Stems> stm;
      { std::lock_guard<std::mutex> lk(trkMx); t = trk; stm = stems; }
      if (!active || !t) { Sleep(2); cur = UINT32_MAX; continue; }
      uint32_t e = epoch.load();
      const int wantMask = e != cur ? mask.load() : msk;
      if (!chans || ssSr != t->sr || wantMask != msk) {
        msk = wantMask; nb = 0;
        for (int i = 0; i < STEM_N; i++) if (msk >> i & 1) bus[nb++] = i;
        sg.init(t->sr);
        chans = 2 + nb * 2;
        // finestra di 120 ms (note basse pulite) con passo di 15 ms invece dei 30 del preset: niente pre-eco
        // davanti ai colpi a tempo cambiato (misurato: 8 ms con il preset, 0,2 ms così), con 4 deck ~8 % di un core
        ss.configure(chans, (int)(t->sr * 0.12), (int)(t->sr * 0.015));
        // spazio per il pre-roll di una ripartenza e per un blocco anche a velocità molto alte
        for (int c = 0; c < CH; c++) in[c].assign((size_t)ss.seekLength() + BLOCK * 8, 0.f);
        ssSr = t->sr; cur = UINT32_MAX;
      }
      const Stems* sp = stm.get();
      const float* ins[CH]; for (int c = 0; c < CH; c++) ins[c] = in[c].data();
      if (e != cur) {
        cur = e;
        ss.reset();
        ssPitch = pitch.load(); ss.setTransposeFactor((float)ssPitch);
        // pre-roll con l'audio vero che precede il punto di partenza: dopo il seek il tempo di lavoro è proprio la
        // partenza, e i primi outputLatency() campioni d'uscita (ancora prima della partenza) si scartano
        const double st0 = startPos.load();
        const int nSeek = ss.seekLength();
        feedPos = st0 + ss.inputLatency() - nSeek;
        feed(nSeek, t.get(), sp);
        ss.seek(ins, nSeek, rate.load());
        outPos = st0; inAcc = 0;
        discard = ss.outputLatency();
      }
      if (ring.size() >= FILL) { Sleep(1); continue; }
      const double r = rate.load();
      if (pitch.load() != ssPitch) { ssPitch = pitch.load(); ss.setTransposeFactor((float)ssPitch); }
      // il rapporto tra ingresso e uscita di ogni blocco fa la velocità; l'avanzo frazionario passa al blocco dopo
      inAcc += BLOCK * r;
      int m = (int)std::floor(inAcc); inAcc -= m;
      m = std::min<int>(m, (int)in[0].size());
      feed(m, t.get(), sp);
      float* outs[CH]; for (int c = 0; c < CH; c++) outs[c] = out[c].data();
      ss.process(ins, m, outs, BLOCK);
      const bool lo = loopOn.load(); const double li = loopIn.load(), lout = loopOut.load();
      for (int i = 0; i < BLOCK && epoch.load() == cur; i++) {
        if (discard > 0) { discard--; continue; }
        StretchFrame fr{out[0][i], out[1][i], outPos, cur, {}};
        for (int b = 0; b < nb; b++) for (int c = 0; c < 2; c++) fr.w[bus[b] * 2 + c] = out[2 + b * 2 + c][i];
        while (!ring.push(fr) && !quit && epoch.load() == cur) Sleep(1);
        outPos += r;
        if (lo && lout > li && outPos >= lout) outPos -= (lout - li);
      }
    }
  }
};

// ---------------------------------------------------------------- effetti per canale
struct DelayLine {
  std::vector<float> b; size_t w = 0;
  void init(size_t n) { b.assign(n, 0.f); w = 0; }
  inline void put(float x) { b[w] = x; w = (w + 1) % b.size(); }
  inline float tap(double d) const {   // d campioni fa (interpolazione lineare)
    double p = (double)w - 1 - d; while (p < 0) p += (double)b.size();
    size_t i = (size_t)p; float f = (float)(p - (double)i);
    return b[i % b.size()] * (1 - f) + b[(i + 1) % b.size()] * f;
  }
};
struct Comb { std::vector<float> b; size_t i = 0; float store = 0; float run(float x, float fb, float damp) { float y = b[i]; store = y * (1 - damp) + store * damp; b[i] = x + store * fb; i = (i + 1) % b.size(); return y; } };
struct Allpass { std::vector<float> b; size_t i = 0; float run(float x) { float y = b[i]; b[i] = x + y * 0.5f; i = (i + 1) % b.size(); return y - x; } };

// riverbero compatto (4 comb + 2 allpass per canale, stile Freeverb)
struct Reverb {
  Comb comb[2][4]; Allpass ap[2][2];
  void init(double sr) {
    const int cl[4] = {1557, 1617, 1491, 1422}, al[2] = {556, 441};
    for (int c = 0; c < 2; c++) {
      for (int k = 0; k < 4; k++) { comb[c][k].b.assign((size_t)((cl[k] + c * 23) * sr / 44100), 0.f); comb[c][k].i = 0; comb[c][k].store = 0; }
      for (int k = 0; k < 2; k++) { ap[c][k].b.assign((size_t)((al[k] + c * 23) * sr / 44100), 0.f); ap[c][k].i = 0; }
    }
  }
  inline float run(int c, float x, float fb, float damp) {
    float rs = 0;
    for (int k = 0; k < 4; k++) rs += comb[c][k].run(x, fb, damp);
    for (int k = 0; k < 2; k++) rs = ap[c][k].run(rs);
    return rs;
  }
};

// SOUND COLOR FX del canale: la manopola COLOR (−1…+1) dosa l'effetto scelto, a sinistra con passa-basso
// e a destra con passa-alto; PARAMETER (0…1) ne cambia il carattere. FILTER usa i filtri del canale.
struct ColorFx {
  enum { SPACE, DUBECHO, CRUSH, SWEEP, NOISE, FILTER, JET, PITCH, GATECOMP };
  std::atomic<int> type{FILTER};
  Smooth color, param, time;   // time = durata di un beat del deck (s): tempo del DUB ECHO e del gate dello SWEEP
  double sr = 48000;
  Reverb rev; DelayLine echo[2]; Biquad wf, bp;
  double ph = 0, crushPh = 0; float hold[2] = {0, 0}, gate = 1; uint32_t rng = 22222;
  double jetPh = 0, pitchPh = 0; float cEnv = 0, cGain = 1;   // JET, PITCH, GATE COMP
  void init(double s) {
    sr = s;
    color.init(0, sr, 15); param.init(0.5f, sr, 30); time.init(0.5f, sr, 60);
    rev.init(sr);
    for (auto& e : echo) e.init((size_t)(sr * 2.6));
    coeffs();
  }
  // a ogni blocco: filtro sul segnale effettato (verso della manopola) e passa-banda dello SWEEP
  void coeffs() {
    const double c = color.v, a = std::abs(c), q = 0.8 + param.v * 3;
    if (c < 0) wf.lowPass(sr, 20000 * std::pow(250.0 / 20000, a), q);
    else wf.highPass(sr, 20 * std::pow(5000.0 / 20, a), q);
    bp.bandPass(sr, 300 * std::pow(20.0, a), 1 + param.v * 6);
  }
  inline float noise() { rng = rng * 1664525u + 1013904223u; return (float)((int32_t)rng) / 2147483648.f; }
  inline void run(float& l, float& r) {
    const int t = type.load(std::memory_order_relaxed);
    const float c = color.next(), a = std::abs(c), p = param.next();
    const double T = std::max(0.02, (double)time.next());
    float x[2] = {l, r};
    switch (t) {
      case SPACE: {
        const float fb = 0.7f + 0.27f * p;
        for (int k = 0; k < 2; k++) x[k] += wf.run(k, rev.run(k, x[k] * a * 0.02f, fb, 0.2f)) * 1.4f;
        break;
      }
      case DUBECHO: {
        const double d = T * 0.75 * sr;
        const float fb = 0.35f + 0.55f * p;
        for (int k = 0; k < 2; k++) { float e = echo[k].tap(d); echo[k].put(x[k] * a + wf.run(k, e) * fb); x[k] += e; }
        break;
      }
      case CRUSH: {
        const float steps = std::pow(2.f, 15.f - a * 12.f);              // da 16 a 4 bit
        crushPh += 1.0 / (1 + a * p * 24);                               // riduzione della frequenza di campionamento
        const bool take = crushPh >= 1; if (take) crushPh -= std::floor(crushPh);
        for (int k = 0; k < 2; k++) {
          if (take || a < 0.01f) hold[k] = std::round(x[k] * steps) / steps;
          x[k] = wf.run(k, a < 0.01f ? x[k] : hold[k]);
        }
        break;
      }
      case SWEEP: {
        if (c < 0) {     // gate a sedicesimi (PARAMETER: più fitto)
          ph += 1.0 / (T * sr / (p > 0.5f ? 8 : 4)); if (ph >= 1) ph -= 1;
          gate += ((ph < 0.5 ? 1.f : 1.f - a) - gate) * 0.004f;
          for (float& v : x) v *= gate;
        } else {         // passa-banda che sale con la manopola
          gate = 1;
          for (int k = 0; k < 2; k++) x[k] += (bp.run(k, x[k]) - x[k]) * a;
        }
        break;
      }
      case NOISE: {
        const float n = noise() * a * (0.05f + 0.25f * p);
        for (int k = 0; k < 2; k++) x[k] = wf.run(k, x[k] + n);
        break;
      }
      case JET: {        // flanger: linea di ritardo di 1–10 ms letta a velocità che oscilla (PARAMETER: velocità e feedback)
        jetPh += (0.1 + 1.9 * p) / sr; if (jetPh >= 1) jetPh -= 1;
        const double d = (0.001 + 0.009 * (0.5 + 0.5 * std::sin(2 * PI * jetPh))) * sr;
        const float fb = 0.2f + 0.6f * p;
        for (int k = 0; k < 2; k++) { float e = echo[k].tap(d); echo[k].put(x[k] + e * fb); x[k] += e * a; }
        break;
      }
      case PITCH: {      // cambio di intonazione: due teste sfasate di mezzo giro su una linea di ritardo che scorre
                         // (COLOR: quantità e verso, su = alza, giù = abbassa; PARAMETER: periodo del ciclo, 50–200 ms)
        const double P = 0.05 + 0.15 * p;
        pitchPh += 1.0 / (P * sr); if (pitchPh >= 1) pitchPh -= 1;
        const double ph2 = pitchPh + 0.5 >= 1 ? pitchPh - 0.5 : pitchPh + 0.5;
        const double f1 = c < 0 ? pitchPh : 1 - pitchPh, f2 = c < 0 ? ph2 : 1 - ph2;   // sul verso: ritardo che cala = su
        const double D0 = 0.02 * sr, DL = 0.01 * sr;
        const float w1 = (float)(0.5 - 0.5 * std::cos(2 * PI * pitchPh)), w2 = (float)(0.5 - 0.5 * std::cos(2 * PI * ph2));
        for (int k = 0; k < 2; k++) {
          const float s = w1 * echo[k].tap(D0 + DL * f1) + w2 * echo[k].tap(D0 + DL * f2);
          echo[k].put(x[k]);
          x[k] += (s - x[k]) * a;
        }
        break;
      }
      case GATECOMP: {   // compressore con gate: sotto soglia chiude (COLOR: quanto), sopra comprime (PARAMETER: rapporto)
        const float lvl = 0.5f * (std::abs(x[0]) + std::abs(x[1]));
        cEnv = std::max(lvl, cEnv * 0.9998f);
        const float thr = 0.15f;
        const float want = cEnv > thr ? 1.f - a * (1.f - std::pow(thr / cEnv, 0.5f + 1.5f * p)) : 1.f - a * 0.9f;
        cGain += (want - cGain) * (want < cGain ? 0.02f : 0.002f);
        x[0] *= cGain; x[1] *= cGain;
        break;
      }
      default: break;   // FILTER: passa-basso / passa-alto del canale (Strip::fh, fl)
    }
    l = x[0]; r = x[1];
  }
};

// RELEASE FX "ECHO": la linea registra sempre l'ultimo audio; quando si accende il brano viene tolto
// e restano solo le ripetizioni, che si spengono da sole
struct EchoOut {
  DelayLine d[2]; Biquad hp, lp; Smooth k, time; std::atomic<bool> on{false}; double sr = 48000;
  void init(double s) {
    sr = s;
    for (auto& x : d) x.init((size_t)(sr * 2.6));
    hp.highPass(sr, 300, 0.7); lp.lowPass(sr, 3500, 0.7);
    k.init(0, sr, 3); time.init(0.25f, sr, 60);
  }
  inline void run(float& l, float& r) {
    const float kk = k.next();
    const double dd = std::max(1.0, std::min(2.5, (double)time.next()) * sr);
    float x[2] = {l, r};
    for (int c = 0; c < 2; c++) {
      float e = d[c].tap(dd), fb = lp.run(c, hp.run(c, e)) * 0.62f;
      d[c].put(x[c] * (1 - kk) + fb * kk);
      x[c] = x[c] * (1 - kk) + e * kk;
    }
    l = x[0]; r = x[1];
  }
};

// BEAT FX: un'unità a tempo assegnabile a un deck (ch 0..3 = A, B, C, D) o al master (ch 4). time = durata dell'effetto
// in secondi (beat scelti × durata di un beat, oppure TIME manuale); depth = LEVEL/DEPTH.
struct BeatFx {
  enum { DELAY, ECHO, PINGPONG, SPIRAL, REVERB, TRANS, FILTER, FLANGER, PHASER, PITCH, SLIPROLL, ROLL, VBRAKE, HELIX, RINGMOD, DOWNECHO, UPECHO, BACKSPIN };
  std::atomic<int> type{ECHO}, ch{4};
  std::atomic<bool> on{false};
  Smooth depth, time, send;
  Smooth fbG;   // guadagno del feedback: sfuma in ~300 ms quando si spegne, così la coda non si interrompe di netto
  double sr = 48000;
  int cur = -1; bool wasOn = false;
  DelayLine dl[2]; Biquad hp, lp, sw; Reverb rev; Allpass diff[2];
  double lfo = 0, apA = 0, pitchPh = 0, brakeT = 0, brakeD = 0, rollR = 0;
  float apz[2][4] = {}, phFb[2] = {0, 0}, gateG = 1;
  std::vector<float> roll; int64_t rollW = 0, rollLen = 0;
  DelayLine sh[2];                                  // DOWN/UP ECHO: linea del ritorno trasposto
  double rmPh = 0, shPh = 0, bsT = 0, bsPos = 0;    // RING MOD (fase), DOWN/UP ECHO (fase), BACKSPIN (ciclo, posizione)
  double maxT = 8;   // tempo più lungo che le linee contengono (s)
  void init(double s, double maxSec = 8) {
    sr = s; maxT = maxSec;
    depth.init(0.5f, sr, 20); time.init(0.5f, sr, 60); send.init(0, sr, 4); fbG.init(0, sr, 300);
    for (auto& d : dl) d.init((size_t)(sr * maxT));
    hp.highPass(sr, 300, 0.7); lp.lowPass(sr, 3500, 0.7);
    rev.init(sr);
    for (int c = 0; c < 2; c++) diff[c].b.assign((size_t)((341 + c * 37) * sr / 44100), 0.f);
    roll.assign((size_t)(sr * maxT) * 2, 0.f);
    for (auto& d : sh) d.init((size_t)(sr * 0.5));
    cur = -1;
  }
  // a ogni blocco: cambio di effetto (si svuotano le linee), invio, filtri che seguono l'LFO
  void block() {
    const int t = type.load(std::memory_order_relaxed);
    if (t != cur) {
      cur = t;
      for (auto& d : dl) std::fill(d.b.begin(), d.b.end(), 0.f);
      std::memset(apz, 0, sizeof apz); phFb[0] = phFb[1] = 0; rollW = 0; rollR = 0; brakeT = brakeD = 0;
      for (auto& d : sh) std::fill(d.b.begin(), d.b.end(), 0.f);
      shPh = 0; bsT = 0; bsPos = 0;
    }
    send.target = on.load(std::memory_order_relaxed) ? 1.f : 0.f;
    fbG.target = send.target.load(std::memory_order_relaxed);
    const double sweep = 0.5 - 0.5 * std::cos(2 * PI * lfo);
    sw.lowPass(sr, 200 * std::pow(60.0, sweep), 2.5);
    const double f = 300 * std::pow(10.0, sweep), tn = std::tan(PI * f / sr);
    apA = (tn - 1) / (tn + 1);
  }
  inline float rollAt(double p, int c) const {   // lettura lineare dal buffer catturato (lunghezza rollLen)
    if (rollLen <= 0 || !std::isfinite(p)) return 0.f;   // niente divisione per zero (il modulo su 0 manda in crash)
    const int64_t i = (int64_t)p; const float f = (float)(p - (double)i);
    const int64_t i0 = i % rollLen, i1 = (i + 1) % rollLen;
    return roll[(size_t)i0 * 2 + c] * (1 - f) + roll[(size_t)i1 * 2 + c] * f;
  }
  inline void run(float& l, float& r) {
    const bool o = on.load(std::memory_order_relaxed);
    const float s = send.next(), dp = depth.next(), fg = fbG.next();
    const double T = std::max(0.005, (double)time.next());
    const double Td = std::min(T, maxT - 0.1) * sr;   // in campioni, entro la linea di ritardo
    lfo += 1.0 / (T * sr); if (lfo >= 1) lfo -= std::floor(lfo);
    if (o && !wasOn) { rollW = 0; rollR = 0; rollLen = std::max<int64_t>(64, (int64_t)Td); brakeT = 0; brakeD = 0; bsT = 0; bsPos = 0; }
    wasOn = o;
    float x[2] = {l, r};
    const float mix = s * std::min(1.f, dp * 2);   // effetti che sostituiscono il suono: oltre metà corsa è tutto effetto
    switch (cur) {
      case DELAY:
        for (int c = 0; c < 2; c++) { float e = dl[c].tap(Td); dl[c].put(x[c] * s); x[c] += e * dp; }
        break;
      case ECHO:
        for (int c = 0; c < 2; c++) { float e = dl[c].tap(Td); dl[c].put(x[c] * s + lp.run(c, hp.run(c, e)) * 0.62f * fg); x[c] += e * dp; }   // il feedback sfuma piano (fbG): spento, la coda svanisce in ~1 s
        break;
      case PINGPONG: {   // le ripetizioni rimbalzano tra sinistra e destra
        float eL = dl[0].tap(Td), eR = dl[1].tap(Td);
        dl[0].put((x[0] + x[1]) * 0.5f * s + eR * 0.6f * fg);
        dl[1].put(eL * 0.6f * fg);
        x[0] += eL * dp; x[1] += eR * dp;
        break;
      }
      case SPIRAL:       // eco lunga e diffusa che si avvolge su sé stessa
        for (int c = 0; c < 2; c++) { float e = dl[c].tap(Td); dl[c].put(x[c] * s + diff[c].run(lp.run(c, e)) * 0.8f * fg); x[c] += e * dp; }
        break;
      case REVERB:
        for (int c = 0; c < 2; c++) x[c] += rev.run(c, x[c] * s * 0.06f, 0.92f, 0.2f) * 1.3f * dp;   // ingresso ×4 rispetto a prima: la coda era troppo bassa
        break;
      case TRANS:        // taglio a tempo: mezzo periodo aperto, mezzo chiuso
        gateG += ((lfo < 0.5 ? 1.f : 1.f - dp * s) - gateG) * 0.01f;
        x[0] *= gateG; x[1] *= gateG;
        break;
      case FILTER:
        for (int c = 0; c < 2; c++) x[c] += (sw.run(c, x[c]) - x[c]) * dp * s;
        break;
      case FLANGER: {
        const double fd = (0.0008 + 0.0045 * (0.5 - 0.5 * std::cos(2 * PI * lfo))) * sr;
        for (int c = 0; c < 2; c++) { float y = dl[c].tap(fd); dl[c].put(x[c] + y * 0.6f); x[c] += y * dp * s; }
        break;
      }
      case PHASER:
        for (int c = 0; c < 2; c++) {
          float y = x[c] + phFb[c] * 0.5f;
          for (int k = 0; k < 4; k++) { float o2 = (float)apA * y + apz[c][k]; apz[c][k] = y - (float)apA * o2; y = o2; }
          phFb[c] = y;
          x[c] += y * dp * s;
        }
        break;
      case PITCH: {      // trasposizione a due testine incrociate: LEVEL/DEPTH da −1 a +1 ottava
        const double ratio = std::pow(2.0, dp * 2 - 1), W = 0.06 * sr;
        pitchPh += (1 - ratio) / W; pitchPh -= std::floor(pitchPh);
        const double p2 = pitchPh + 0.5 - std::floor(pitchPh + 0.5);
        const float g1 = (float)(1 - std::abs(2 * pitchPh - 1)), g2 = (float)(1 - std::abs(2 * p2 - 1));
        for (int c = 0; c < 2; c++) {
          dl[c].put(x[c]);
          float y = dl[c].tap(pitchPh * W + 2) * g1 + dl[c].tap(p2 * W + 2) * g2;
          x[c] += (y - x[c]) * s;
        }
        break;
      }
      case SLIPROLL: case ROLL: case HELIX: {
        // all'accensione si cattura un tratto lungo quanto il beat scelto, poi lo si ripete;
        // SLIP ROLL segue il beat anche mentre suona, HELIX lo ripete trasposto (LEVEL/DEPTH)
        if (s < 0.0005f) break;
        if (cur == SLIPROLL) rollLen = std::max<int64_t>(64, std::min<int64_t>((int64_t)Td, (int64_t)roll.size() / 2));
        float y[2];
        if (rollW < rollLen) {
          if (o) { roll[(size_t)rollW * 2] = x[0]; roll[(size_t)rollW * 2 + 1] = x[1]; rollW++; }
          y[0] = x[0]; y[1] = x[1];
        } else {
          y[0] = rollAt(rollR, 0); y[1] = rollAt(rollR, 1);
          rollR += cur == HELIX ? std::pow(2.0, (dp - 0.5) * 2) : 1.0;
          if (rollR >= (double)rollLen) rollR -= (double)rollLen * std::floor(rollR / (double)rollLen);
        }
        const float m = cur == HELIX ? s : mix;
        for (int c = 0; c < 2; c++) x[c] += (y[c] - x[c]) * m;
        break;
      }
      case VBRAKE: {     // il suono rallenta fino a fermarsi in un tempo pari al beat scelto
        for (int c = 0; c < 2; c++) dl[c].put(x[c]);
        if (s < 0.0005f) break;
        const double speed = std::max(0.0, 1 - brakeT / std::max(T, 0.05));
        if (o) brakeT += 1 / sr;
        brakeD = std::min(brakeD + (1 - speed), (double)dl[0].b.size() - 4);
        const float g = speed > 0.002 ? 1.f : 0.f;
        for (int c = 0; c < 2; c++) x[c] += (dl[c].tap(brakeD) * g - x[c]) * mix;
        break;
      }
      case RINGMOD: {    // modulazione ad anello: il suono moltiplicato per un'onda; DEPTH = frequenza (50 Hz – 2 kHz), LEVEL = miscela
        rmPh += 50 * std::pow(40.0, dp) / sr; rmPh -= std::floor(rmPh);
        const float m = (float)std::sin(2 * PI * rmPh);
        for (int c = 0; c < 2; c++) x[c] += (x[c] * m - x[c]) * s;
        break;
      }
      case DOWNECHO: case UPECHO: {   // eco le cui ripetizioni (dalla seconda in poi) scendono o salgono di tono: DEPTH = quanto
        const double ratio = cur == DOWNECHO ? std::pow(2.0, -dp) : std::pow(2.0, dp), W = 0.06 * sr;
        shPh += (1 - ratio) / W; shPh -= std::floor(shPh);
        const double p2 = shPh + 0.5 - std::floor(shPh + 0.5);
        const float g1 = (float)(1 - std::abs(2 * shPh - 1)), g2 = (float)(1 - std::abs(2 * p2 - 1));
        for (int c = 0; c < 2; c++) {
          const float e = dl[c].tap(Td);
          sh[c].put(e);
          const float y = sh[c].tap(shPh * W + 2) * g1 + sh[c].tap(p2 * W + 2) * g2;
          dl[c].put(x[c] * s + y * 0.62f * fg);
          x[c] += e * dp;
        }
        break;
      }
      case BACKSPIN: {   // il beat appena suonato viene catturato e riprodotto: rallenta, si ferma e torna indietro
        if (s < 0.0005f) break;
        float y[2];
        if (rollW < rollLen) {
          if (o) { roll[(size_t)rollW * 2] = x[0]; roll[(size_t)rollW * 2 + 1] = x[1]; rollW++; }
          y[0] = x[0]; y[1] = x[1];
        } else {
          bsT += 1.0 / (double)rollLen; if (bsT >= 1) bsT -= 1;
          bsPos += 1 - 2 * bsT;                       // velocità da +1 a −1 durante il ciclo
          bsPos -= (double)rollLen * std::floor(bsPos / (double)rollLen);
          y[0] = rollAt(bsPos, 0); y[1] = rollAt(bsPos, 1);
        }
        for (int c = 0; c < 2; c++) x[c] += (y[c] - x[c]) * mix;
        break;
      }
    }
    l = x[0]; r = x[1];
  }
};

// Effetto di una parte STEMS: menu (type), manopola (amt, 0 = niente … 1 = tutto), ON/OFF. Spento, la parte resta
// ancora un po' sul suo canale con l'effetto a zero, così le code di eco e riverbero si spengono da sole.
struct StemFx {
  enum { ECHO, REVERB, LOWPASS, HIGHPASS, FLANGER, CRUSH, GATE, PITCHUP, PITCHDOWN, BEAT };
  // da BEAT in poi: gli effetti del BEAT FX, ognuno con la coda (s) da lasciar finire
  struct Beat { int fx; float tail; };
  static constexpr Beat BEATS[] = {
    {BeatFx::DELAY, 4.5f}, {BeatFx::PINGPONG, 6}, {BeatFx::SPIRAL, 6}, {BeatFx::TRANS, 0.2f}, {BeatFx::FILTER, 0.2f}, {BeatFx::PHASER, 0.2f}, {BeatFx::SLIPROLL, 0.2f},
    {BeatFx::ROLL, 0.2f}, {BeatFx::VBRAKE, 0.2f}, {BeatFx::HELIX, 0.2f}, {BeatFx::RINGMOD, 0.2f}, {BeatFx::DOWNECHO, 6}, {BeatFx::UPECHO, 6}, {BeatFx::BACKSPIN, 0.2f}};
  static constexpr int TYPES = BEAT + (int)(sizeof BEATS / sizeof *BEATS);
  std::atomic<int> type{ECHO}; std::atomic<bool> on{false}; std::atomic<float> amt{0.5f}, beats{1};   // beats = durata: ECHO, GATE e quelli del BEAT FX
  float bt = 1;                  // durata in uso (quella dell'effetto cur)
  bool route = false;            // la parte passa di qui (thread audio)
  int cur = -1; int64_t tail = 0; double sr = 48000, ph = 0;
  ColorFx c; Smooth v; Biquad f; BeatFx b;
  void init(double s) { sr = s; c.init(s); b.init(s, 4.3); b.on = false; v.init(0, s, 15); route = false; cur = -1; }
  void block(int n, float beat) {
    const int want = type.load(std::memory_order_relaxed);
    const bool o = on.load(std::memory_order_relaxed);
    const float nb = beats.load(std::memory_order_relaxed);
    // un effetto diverso entra quando quello di prima è sceso a zero, con le linee di ritardo vuote
    if (want != cur && (!route || (v.v < 1e-3f && (cur < BEAT || b.depth.v < 1e-3f)))) {
      cur = want; bt = nb; v.init(0, sr, 15); f = Biquad(); ph = 0;
      if (cur < BEAT) c.init(sr);
      else {
        b.type = BEATS[cur - BEAT].fx; b.cur = -1; b.wasOn = false;   // cur = -1: b.block() svuota le linee
        b.depth.init(amt.load(std::memory_order_relaxed), sr, 20); b.time.init(beat * bt, sr, 60);
        b.send.init(0, sr, 4); b.fbG.init(0, sr, 300);
      }
    }
    if (o) { route = true; tail = (int64_t)(sr * (cur >= BEAT ? BEATS[cur - BEAT].tail : cur == ECHO || cur == REVERB ? 6 : 0.2)); }
    else if (route && (tail -= n) <= 0) { route = false; cur = -1; }
    if (!route) return;
    // durata cambiata: gli effetti che catturano un tratto all'accensione (ROLL, HELIX, BACKSPIN) e BRAKE ricominciano
    if (want == cur && nb != bt) { bt = nb; b.wasOn = false; }
    const float a = o && want == cur ? amt.load(std::memory_order_relaxed) : 0.f;
    v.target = a;
    if (cur >= BEAT) {   // spento, la coda continua al suo livello; se si sceglie un altro effetto sfuma
      b.on = o && want == cur;
      b.depth.target = want == cur ? amt.load(std::memory_order_relaxed) : 0.f;
      b.time.target = beat * bt;
      b.block();
      return;
    }
    // ColorFx: l'eco dura 3/4 del suo tempo, il gate 1/4; 3,4 s è il massimo che la linea dell'eco contiene
    c.time.target = cur == ECHO ? std::min(3.4f, beat * bt / 0.75f) : cur == GATE ? beat * bt * 4 : beat;
    c.color.target = cur == GATE ? -a : a;
    c.type = cur == ECHO ? ColorFx::DUBECHO : cur == REVERB ? ColorFx::SPACE : cur == FLANGER ? ColorFx::JET : cur == CRUSH ? ColorFx::CRUSH : cur == GATE ? ColorFx::SWEEP : ColorFx::FILTER;
    c.coeffs();
    c.wf.lowPass(sr, cur == CRUSH ? 18000 : 7000, 0.7);   // eco e riverbero un po' più scuri della parte, senza toglierle i bassi
    const double x = v.v;
    if (cur == LOWPASS) f.lowPass(sr, 20000 * std::pow(200.0 / 20000, x), 1.0);
    else if (cur == HIGHPASS) f.highPass(sr, 20 * std::pow(5000.0 / 20, x), 1.0);
  }
  inline void run(float& l, float& r) {
    const float a = v.next();
    if (cur >= BEAT) { b.run(l, r); return; }
    if (cur == LOWPASS || cur == HIGHPASS) { l = f.run(0, l); r = f.run(1, r); return; }
    if (cur == PITCHUP || cur == PITCHDOWN) {   // fino a un'ottava: due teste incrociate su un ritardo che scorre
      const double ratio = std::pow(2.0, cur == PITCHUP ? a : -a), W = 0.05 * sr;
      ph += (1 - ratio) / W; ph -= std::floor(ph);
      const double p2 = ph >= 0.5 ? ph - 0.5 : ph + 0.5;
      const float w1 = (float)(0.5 - 0.5 * std::cos(2 * PI * ph)), wet = std::min(1.f, a * 30);
      float* x[2] = {&l, &r};
      for (int k = 0; k < 2; k++) {
        c.echo[k].put(*x[k]);
        const float s = w1 * c.echo[k].tap(W * ph) + (1 - w1) * c.echo[k].tap(W * p2);
        *x[k] += (s - *x[k]) * wet;
      }
      return;
    }
    c.run(l, r);
  }
};

// ---------------------------------------------------------------- canale del mixer
struct Strip {
  Smooth trim, fader, xf, cue, eqLow, eqMid, eqHigh, hpf, lpf;
  Biquad bl, bm, bh, fh, fl;
  ColorFx color;
  EchoOut eo;
  std::atomic<float> peak{0};
  double sr = 48000;
  void init(double s) {
    sr = s;
    trim.init(1, sr); fader.init(1, sr); xf.init(1, sr); cue.init(0, sr);
    eqLow.init(0, sr, 15); eqMid.init(0, sr, 15); eqHigh.init(0, sr, 15); hpf.init(10, sr, 15); lpf.init(20000, sr, 15);
    color.init(sr); eo.init(sr);
    coeffs(1);
  }
  // EQ e filtro: i coefficienti si ricalcolano a ogni blocco seguendo la rampa dei parametri
  void coeffs(int n) {
    auto adv = [&](Smooth& s) { float v = s.v, t = s.target.load(); for (int i = 0; i < n; i++) v += (t - v) * s.k; s.v = v; return v; };
    bl.lowShelf(sr, 220, adv(eqLow)); bm.peaking(sr, 1000, 0.7, adv(eqMid)); bh.highShelf(sr, 3200, adv(eqHigh));
    // COLOR FX FILTER: PARAMETER ne regola la risonanza
    const double q = color.type.load() == ColorFx::FILTER ? 0.7 + color.param.v * 4 : 0.9;
    fh.highPass(sr, std::max(10.f, adv(hpf)), q); fl.lowPass(sr, std::min((float)(sr * 0.45), adv(lpf)), q);
    color.coeffs();
    eo.k.target = eo.on.load() ? 1.f : 0.f;
  }
};

// ---------------------------------------------------------------- deck
enum ScrMode { SCR_NONE, SCR_HAND, SCR_MOTOR, SCR_OFF };

struct Deck {
  std::shared_ptr<Track> trk;    // tenuto vivo anche dal thread dei comandi: qui non si libera mai
  double pos = 0;                // frame del brano
  bool playing = false;
  std::atomic<double> rate{1};   // velocità (1 = normale)
  std::atomic<bool> keylock{true};
  std::atomic<bool> reverse{false};   // DIRECTION REV
  // rampa di velocità (VINYL SPEED ADJ, brake e backspin): moltiplicatore che va da un valore all'altro;
  // arrivato a 0 il deck si ferma. Durante la rampa il key lock è escluso, come su un giradischi.
  bool ramping = false; double rampMul = 1, rampTo = 1, rampStep = 0;
  bool loopOn = false; double loopIn = 0, loopOut = 0;
  // scratch
  int scr = SCR_NONE; double target = 0, vel = 0, scrGain = 0, gateGain = 1; int gate = 0; double dc[4] = {0, 0, 0, 0}; double motorRate = 1;
  // key lock
  Stretch st;
  bool stretched = false;        // si sta suonando l'audio stirato
  double switchAt = -1;          // posizione a cui passare all'audio stirato
  uint32_t epochReq = 0;
  float xfadeK = 0;              // dissolvenza diretto → stirato
  std::atomic<int> restarts{0};  // quante volte il key lock è dovuto ripartire (diagnostica)
  // stato letto dal thread di stato
  std::atomic<double> posSec{0};
  std::atomic<int> stPlaying{0}, stScr{0};
  std::atomic<int> ended{0};
  double outSr = 48000;
  // STEMS: parti del brano e volumi (VOCAL, INST, BASS, DRUMS) voluti e attuali
  std::shared_ptr<Stems> stems;
  std::atomic<float> stemT[STEM_N];
  std::atomic<bool> stemChanged{false};   // con il key lock: si riparte, così il cambio non aspetta il ritardo dello stretch
  StemGain sg;
  // parti con un effetto: escono su canali loro (w: 8 righe da WN campioni), l'effetto lo mette il motore dopo il key lock
  static constexpr int WN = 8192;
  int route = 0; std::vector<float> w = std::vector<float>(STEM_N * 2 * WN); float* L0 = nullptr;
  double dcw[STEM_N * 4] = {};

  Deck() { for (auto& x : stemT) x = 1.f; st.stemT = stemT; }

  double srr() const { return trk ? trk->sr / outSr : 1.0; }

  // lettura interpolata del brano, rimescolato secondo gli STEMS se qualche parte è abbassata
  inline void read(const float* pcm, int64_t fr, double p, float& l, float& r, float* ws) {
    if (route) {
      for (int b = -1; b < STEM_N; b++) {
        if (b >= 0 && !(route >> b & 1)) continue;
        float G[STEM_N]; sg.split(route, b, G);
        const Stems* s = stems.get();
        readCubicFn([&](int64_t k, int c) { return StemGain::mix(G, pcm, s, k, c); }, fr, p, b < 0 ? l : ws[b * 2], b < 0 ? r : ws[b * 2 + 1]);
      }
      return;
    }
    if (sg.flat || !stems) { readCubic(pcm, fr, p, l, r); return; }
    const Stems* s = stems.get();
    readCubicFn([&](int64_t k, int c) { return sg.at(pcm, s, k, c); }, fr, p, l, r);
  }

  inline void putW(const float* at, const float* ws) {   // at: il campione di L che si sta scrivendo
    if (route) for (int c = 0; c < STEM_N * 2; c++) w[(size_t)c * WN + (at - L0)] = ws[c];
  }
  // un blocco, con le parti di `want` (bit) sui loro canali
  void renderBlock(float* L, float* R, int n, int want) {
    L0 = L;
    if (want) for (int c = 0; c < STEM_N * 2; c++) std::fill_n(&w[(size_t)c * WN], n, 0.f);
    const int m = stems ? want : 0;
    if (m != route) { route = m; if (st.active.load()) requestStretch(pos); }
    render(L, R, n);
  }

  void requestStretch(double fromPos) {
    // l'audio stirato partirà ~60 ms più avanti (il thread deve prepararlo): fino ad allora suona il percorso diretto
    double sp = fromPos + 0.06 * outSr * rate.load() * srr();
    if (loopOn && loopOut > loopIn && sp >= loopOut) sp = loopIn + std::fmod(sp - loopIn, loopOut - loopIn);
    st.startPos = sp;
    st.loopOn = loopOn; st.loopIn = loopIn; st.loopOut = loopOut;
    st.rate = rate.load() * srr();
    st.pitch = srr();
    st.mask = route;
    epochReq = st.epoch.fetch_add(1) + 1;
    restarts++;
    st.active = true;
    switchAt = sp;
    stretched = false;
  }
  void dropStretch() { st.active = false; stretched = false; switchAt = -1; }

  // si usa l'audio stirato (key lock) solo andando avanti a velocità costante
  bool stretchable() const { return keylock && !reverse && !ramping && scr == SCR_NONE; }
  void seek(double frames) {
    pos = std::max(0.0, std::min(frames, trk ? (double)trk->frames - 1 : 0.0));
    if (playing && stretchable()) requestStretch(pos); else dropStretch();
  }
  void setPlaying(bool p) {
    if (!trk) p = false;
    playing = p;
    ramping = false; rampMul = 1;
    if (p && stretchable()) requestStretch(pos); else dropStretch();
  }
  void startRamp(double from, double to, double secs) {
    if (!trk || scr != SCR_NONE) return;
    if (!playing) { ended = 0; playing = true; }
    ramping = true; rampMul = from; rampTo = to;
    rampStep = (to - from) / std::max(1.0, secs * outSr);
    dropStretch();
  }
  inline void wrapLoop(double& p) const {
    if (!loopOn || loopOut <= loopIn) return;
    if (p >= loopOut) p = loopIn + std::fmod(p - loopIn, loopOut - loopIn);
    else if (p < loopIn && (reverse || rampMul < 0)) p = loopOut - std::fmod(loopIn - p, loopOut - loopIn);
  }

  void silence(float* L, float* R, int from, int n) { for (int j = from; j < n; j++) L[j] = R[j] = 0; }

  void render(float* L, float* R, int n) {
    if (!trk) { silence(L, R, 0, n); publish(); return; }
    const double s = srr();
    const float* pcm = trk->pcm.data();
    const int64_t fr = trk->frames;
    if (scr != SCR_NONE) { renderScratch(L, R, n, pcm, fr, s); publish(); return; }
    if (!playing) { silence(L, R, 0, n); publish(); return; }
    if (reverse.load() || ramping) { renderVarispeed(L, R, n, pcm, fr, s); publish(); return; }

    const double step = rate.load() * s;
    const bool kl = keylock.load();
    if (kl && !st.active.load()) requestStretch(pos);
    // una parte STEMS accesa o spenta: l'audio già stirato ha i volumi vecchi (~100 ms di ritardo dentro
    // Signalsmith Stretch), quindi si riparte come dopo un seek: per ~60 ms suona il percorso diretto con i volumi nuovi
    if (stemChanged.exchange(false) && kl && stems && st.active.load()) requestStretch(pos);
    if (!kl && st.active.load()) dropStretch();
    st.rate = step; st.pitch = s; st.loopOn = loopOn; st.loopIn = loopIn; st.loopOut = loopOut;
    for (int i = 0; i < n; i++) {
      sg.step(stemT);
      bool fromSt = false; float sl = 0, sr = 0, sw[STEM_N * 2] = {}, dw[STEM_N * 2] = {};
      if (kl) {
        if (!stretched && switchAt >= 0 && pos >= switchAt) {
          // scarta l'audio di richieste vecchie; se il thread è pronto si passa all'audio stirato
          StretchFrame f;
          while (st.ring.size() > 0 && st.ring.buf[st.ring.tail.load()].epoch != epochReq) st.ring.pop(f);
          if (st.ring.size() >= (size_t)n) { stretched = true; xfadeK = 0; }
          else requestStretch(pos);     // non ancora pronto: si riprova poco più avanti
        }
        if (stretched) {
          StretchFrame f; bool got = false;
          while (st.ring.pop(f)) if (f.epoch == epochReq) { got = true; break; }
          if (got) { fromSt = true; sl = f.l; sr = f.r; pos = f.pos; std::copy_n(f.w, STEM_N * 2, sw); }
          else requestStretch(pos);       // il thread è rimasto indietro: diretto finché non riparte
        }
      }
      float dl = 0, dr = 0;
      if (!fromSt || xfadeK < 1) read(pcm, fr, pos, dl, dr, dw);
      if (fromSt) { xfadeK = std::min(1.f, xfadeK + 1.f / 96); L[i] = dl + (sl - dl) * xfadeK; R[i] = dr + (sr - dr) * xfadeK; for (int c = 0; c < STEM_N * 2; c++) dw[c] += (sw[c] - dw[c]) * xfadeK; }
      else { L[i] = dl; R[i] = dr; }
      putW(L + i, dw);
      pos += step;
      wrapLoop(pos);
      if (pos >= (double)fr) { playing = false; ended = 1; dropStretch(); silence(L, R, i + 1, n); break; }
    }
    publish();
  }

  // al contrario o in rampa: lettura diretta a velocità variabile (anche negativa), senza key lock
  void renderVarispeed(float* L, float* R, int n, const float* pcm, int64_t fr, double s) {
    if (st.active.load()) dropStretch();
    const double dir = reverse.load() ? -1 : 1;
    for (int i = 0; i < n; i++) {
      sg.step(stemT);
      float ws[STEM_N * 2] = {};
      read(pcm, fr, pos, L[i], R[i], ws);
      putW(L + i, ws);
      if (ramping) {
        rampMul += rampStep;
        if ((rampStep <= 0 && rampMul <= rampTo) || (rampStep > 0 && rampMul >= rampTo)) {
          rampMul = rampTo; ramping = false;
          if (rampTo == 0) { playing = false; rampMul = 1; silence(L, R, i + 1, n); return; }
          if (!reverse.load()) {   // tornato a velocità piena in avanti: si riprende il percorso normale (key lock)
            rampMul = 1;
            if (stretchable()) requestStretch(pos);
            int rest = n - i - 1;
            pos += rate.load() * s; wrapLoop(pos);
            if (rest > 0) render(L + i + 1, R + i + 1, rest);
            return;
          }
        }
      }
      pos += rate.load() * s * rampMul * dir;
      wrapLoop(pos);
      if (pos >= (double)fr) { playing = false; ended = 1; ramping = false; rampMul = 1; silence(L, R, i + 1, n); return; }
      if (pos < 0) { pos = 0; playing = false; ramping = false; rampMul = 1; silence(L, R, i + 1, n); return; }
    }
  }

  void renderScratch(float* L, float* R, int n, const float* pcm, int64_t fr, double s) {
    // stessa fisica del vecchio worklet: la posizione insegue la mano con ~25 ms di ritardo
    const double follow = 1.0 / (0.025 * outSr);
    const double kv = 1 - std::pow(1 - 0.004, 48000.0 / outSr), km = 1 - std::pow(1 - 0.0008, 48000.0 / outSr);
    const double fric = std::pow(0.995, 48000.0 / outSr);
    for (int i = 0; i < n; i++) {
      if (scr == SCR_HAND) vel += (std::max(-6.0 * s, std::min(6.0 * s, (target - pos) * follow)) - vel) * kv;
      else if (scr == SCR_MOTOR) vel += (motorRate * s - vel) * km;
      else vel *= fric;
      scrGain = scr == SCR_OFF ? std::max(0.0, scrGain - 1.0 / 256) : std::min(1.0, scrGain + 1.0 / 128);
      double v = vel / s;
      bool open = scr == SCR_MOTOR || gate == 0 || (gate == 2 ? v > 0.05 : v < -0.05);
      gateGain += ((open ? 1.0 : 0.0) - gateGain) * 0.05;
      pos += vel;
      if (pos < 0) { pos = 0; vel = 0; }
      if (pos > (double)fr - 2) { pos = (double)fr - 2; vel = 0; }
      sg.step(stemT);
      float xl, xr, ws[STEM_N * 2] = {}; read(pcm, fr, pos, xl, xr, ws);
      // prima si toglie la componente continua (disco fermo = silenzio), poi volume e taglio per verso
      dc[1] = xl - dc[0] + 0.998 * dc[1]; dc[0] = xl;
      dc[3] = xr - dc[2] + 0.998 * dc[3]; dc[2] = xr;
      float g = (float)(scrGain * gateGain);
      L[i] = (float)dc[1] * g; R[i] = (float)dc[3] * g;
      if (route) {
        for (int c = 0; c < STEM_N * 2; c++) { double* z = &dcw[c * 2]; z[1] = ws[c] - z[0] + 0.998 * z[1]; z[0] = ws[c]; ws[c] = (float)z[1] * g; }
        putW(L + i, ws);
      }
      // il motore ha riportato il piatto a velocità: si riprende la riproduzione normale senza salti
      if (scr == SCR_MOTOR && std::abs(vel - motorRate * s) < 0.002 * s) {
        scr = SCR_NONE; vel = 0; setPlaying(true);
        int rest = n - i - 1;
        if (rest > 0) render(L + i + 1, R + i + 1, rest);
        return;
      }
      if (scr == SCR_OFF && scrGain <= 0) { scr = SCR_NONE; vel = 0; playing = false; silence(L, R, i + 1, n); return; }
    }
  }

  void publish() {
    posSec.store(trk ? pos / trk->sr : 0, std::memory_order_relaxed);
    stPlaying.store(playing ? 1 : 0, std::memory_order_relaxed);
    stScr.store(scr, std::memory_order_relaxed);
  }
};

// ---------------------------------------------------------------- sampler
struct Pad { std::shared_ptr<Track> trk; double pos = 0; bool playing = false, loop = false; double rate = 1; float gain = 1; float fx = 0; };   // fx: quanto del pad va in eco e riverbero (0…1)

// effetti del sampler sul bus dei pad (prima del fader del sampler): FILTER (−1…+1: sinistra passa-basso,
// destra passa-alto), ECHO e REVERB (invii 0…1), tempo dell'eco in secondi
struct PadFx {
  Smooth echo, rev, echoT;
  std::atomic<float> filt{0};
  DelayLine dl[2]; Reverb rv; Biquad flt; double sr = 48000;
  void init(double s) {
    sr = s;
    echo.init(0, sr, 20); rev.init(0, sr, 20); echoT.init(0.375f, sr, 60);
    for (auto& d : dl) d.init((size_t)(sr * 2.2));
    rv.init(sr);
  }
  // una volta per blocco: coefficienti del filtro (la rampa del filtro è a scalini di blocco)
  void block() {
    const float f = filt.load(std::memory_order_relaxed), a = std::abs(f);
    if (f < -0.01f) flt.lowPass(sr, 20000 * std::pow(250.0 / 20000, a), 0.9);
    else if (f > 0.01f) flt.highPass(sr, 20 * std::pow(5000.0 / 20, a), 0.9);
    else { flt.b0 = 1; flt.b1 = flt.b2 = flt.a1 = flt.a2 = 0; }
  }
  // (l, r): bus dei pad, filtrato in uscita; (il, ir): invii per pad verso eco e riverbero
  inline void run(float& l, float& r, float il, float ir) {
    const float fe = echo.next(), fr = rev.next();
    const float x0 = flt.run(0, l), x1 = flt.run(1, r);
    const double d = echoT.next() * sr;
    const float e0 = dl[0].tap(d), e1 = dl[1].tap(d);
    dl[0].put(il + e0 * 0.45f); dl[1].put(ir + e1 * 0.45f);
    l = x0 + e0 * fe + rv.run(0, il * fr * 0.06f, 0.9f, 0.2f) * 1.3f;
    r = x1 + e1 * fe + rv.run(1, ir * fr * 0.06f, 0.9f, 0.2f) * 1.3f;
  }
};

// ---------------------------------------------------------------- sequencer ritmico (PATTERN, come in Traktor)
// 8 righe (un suono ciascuna) × 16 passi da un sedicesimo: il pattern dura una battuta e riparte sul beat 0
// della griglia. Il tempo viene dal deck scelto (la sua posizione nel brano convertita in beat con il tratto di
// griglia che manda l'interfaccia, anche flessibile) oppure da un BPM interno; lo swing ritarda i passi dispari.
struct Seq {
  static constexpr int ROWS = 8, STEPS = 16;
  struct Voice { double pos = 0; bool on = false; float g = 1, fade = 1; };
  std::shared_ptr<Track> snd[ROWS];
  std::atomic<uint32_t> pat[ROWS];
  std::atomic<float> rowVol[ROWS];
  std::atomic<bool> on{false}, cue{false};
  std::atomic<int> src{-1};             // -1 tempo interno, 0..3 deck A..D
  std::atomic<double> bpm{120};
  std::atomic<float> swing{0};          // 0 … 0,5 di sedicesimo
  Smooth vol;
  Voice v[ROWS], tail[ROWS];            // tail: il colpo precedente che sfuma quando la riga riparte
  // tratto di griglia del deck: beat = b0 + (t − t0) / len
  double t0 = 0, b0 = 0, len = 0.5;
  double beat = 0;                      // posizione attuale in beat
  int64_t next = 0;                     // prossimo sedicesimo (assoluto) da suonare
  bool primed = false;
  std::atomic<int> step{-1};            // passo in corso (per l'interfaccia)
  Seq() { for (int r = 0; r < ROWS; r++) { pat[r] = 0; rowVol[r] = 1.f; } }

  void trigger(int s) {
    for (int r = 0; r < ROWS; r++) {
      if (!snd[r] || !((pat[r].load(std::memory_order_relaxed) >> s) & 1u)) continue;
      if (v[r].on) { tail[r] = v[r]; tail[r].fade = 1; }
      v[r].pos = 0; v[r].on = true; v[r].g = rowVol[r].load(std::memory_order_relaxed); v[r].fade = 1;
    }
  }
  // avanza il tempo di un campione (nb = beat attuale se arriva dal deck, altrimenti NAN) e suona i passi
  inline void clock(double nb, double sr) {
    beat = std::isnan(nb) ? beat + bpm.load(std::memory_order_relaxed) / 60.0 / sr : nb;
    const double s16 = beat * 4;
    // partenza, salto (loop, seek, cambio di sorgente): si riparte dal passo attuale senza suonare quelli saltati;
    // un passo raggiunto per un pelo (≤ 5 % di sedicesimo) si suona, così l'inizio di un loop non si perde
    if (!primed || s16 < (double)next - 1.0001 || s16 > (double)next + 4) { next = (int64_t)std::ceil(s16 - 0.05); primed = true; }
    const double sw = swing.load(std::memory_order_relaxed);
    while (s16 >= (double)next + ((next & 1) ? sw : 0.0)) { trigger((int)(((next % STEPS) + STEPS) % STEPS)); next++; }
  }
  inline void voice(Voice& x, const Track& t, double st, float& l, float& r, float fadeStep) {
    if (x.pos >= (double)t.frames - 1) { x.on = false; return; }
    float a, b; readCubic(t.pcm.data(), t.frames, x.pos, a, b);
    l += a * x.g * x.fade; r += b * x.g * x.fade;
    x.pos += st;
    if (fadeStep > 0) { x.fade -= fadeStep; if (x.fade <= 0) x.on = false; }
  }
};

// ---------------------------------------------------------------- preascolto dalla libreria
// Un brano a velocità normale che suona solo nel bus cuffia, mai nel master: il DJ sente il prossimo brano
// senza caricarlo su un deck. 3 ms di dissolvenza in partenza, in pausa e dopo un salto, contro i click.
struct Preview {
  std::shared_ptr<Track> trk;
  double pos = 0;                      // frame del file
  bool playing = false;
  float fade = 0;
  int gen = 0;                         // numero dell'ultima richiesta applicata: una più vecchia non passa
  std::atomic<double> posSec{0};
  std::atomic<int> stPlaying{0};
  std::atomic<float> peak{0};
  std::atomic<int> ended{0};
};

// ---------------------------------------------------------------- comandi verso il thread audio
enum CmdT { C_PLAY, C_PAUSE, C_SEEK, C_TRACK, C_LOOP, C_SCR_START, C_SCR_MOVE, C_SCR_END, C_SCR_GATE, C_PAD_TRACK, C_PAD_PLAY, C_PAD_STOP, C_TONE, C_REV, C_RAMP,
            C_STEMS, C_SEQ_TRACK, C_SEQ_CLOCK, C_CAP, C_PV_TRACK, C_PV_PLAY, C_PV_PAUSE, C_PV_SEEK };
struct Cmd { CmdT t; int d; double a = 0, b = 0, c = 0, e = 0; std::shared_ptr<Track>* trk = nullptr; std::shared_ptr<Stems>* stm = nullptr; };

// ---------------------------------------------------------------- scheda staccata
// Una scheda tolta, spenta o disattivata non dà più eventi o risponde "dispositivo non valido": chi la usa lo dice una
// volta ("E lost <chi>") e smette; la riapre l'app, sulla stessa scheda quando torna o su un'altra.
static bool devGone(HRESULT hr) { return hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_SERVICE_NOT_RUNNING; }
static const int LOST_WAITS = 5;       // attese da 200 ms senza eventi: dopo 1 s la scheda è persa

// ---------------------------------------------------------------- uscita WASAPI
struct Output {
  IMMDevice* dev = nullptr;
  IAudioClient* ac = nullptr;
  IAudioRenderClient* rc = nullptr;
  IAudioClock* clk = nullptr;
  HANDLE ev = nullptr;
  WAVEFORMATEXTENSIBLE fx{};
  bool exclusive = false, isFloat = true;
  UINT32 frames = 0;
  double sr = 48000, periodMs = 0, latencyMs = 0, clkFreq = 0;
  int64_t written = 0;                 // campioni consegnati alla scheda
  std::string err;

  // ms di audio consegnato ma non ancora suonato: posizione scritta meno posizione che la scheda sta riproducendo
  double queuedMs() const {
    UINT64 p = 0, q = 0;
    if (!clk || clkFreq <= 0 || FAILED(clk->GetPosition(&p, &q))) return 0;
    return 1000.0 * (written - (double)p * sr / clkFreq) / sr;
  }

  static bool fmtOk(IAudioClient* ac, WAVEFORMATEXTENSIBLE& fx, int rate, WORD bits, WORD valid, const GUID& sub) {
    fx = {};
    fx.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE; fx.Format.nChannels = 2; fx.Format.nSamplesPerSec = rate;
    fx.Format.wBitsPerSample = bits; fx.Format.nBlockAlign = 2 * bits / 8; fx.Format.nAvgBytesPerSec = rate * fx.Format.nBlockAlign;
    fx.Format.cbSize = 22; fx.Samples.wValidBitsPerSample = valid; fx.dwChannelMask = SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT; fx.SubFormat = sub;
    return ac->IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &fx.Format, nullptr) == S_OK;
  }

  bool open(IMMDevice* d, bool wantExclusive, double wantMs) {
    dev = d;
    HRESULT hr = dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&ac);
    if (FAILED(hr)) { err = "activate"; return false; }
    REFERENCE_TIME defP = 0, minP = 0; ac->GetDevicePeriod(&defP, &minP);
    ev = CreateEvent(nullptr, FALSE, FALSE, nullptr);
    if (wantExclusive) {
      bool ok = false;
      for (int r : {48000, 44100}) {
        if (ok) break;
        ok = fmtOk(ac, fx, r, 32, 32, KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) || fmtOk(ac, fx, r, 32, 24, KSDATAFORMAT_SUBTYPE_PCM) ||
             fmtOk(ac, fx, r, 32, 32, KSDATAFORMAT_SUBTYPE_PCM) || fmtOk(ac, fx, r, 16, 16, KSDATAFORMAT_SUBTYPE_PCM);
      }
      if (ok) {
        REFERENCE_TIME per = std::max<REFERENCE_TIME>(minP, (REFERENCE_TIME)(wantMs * 10000));
        hr = ac->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, per, per, &fx.Format, nullptr);
        if (hr == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED) {
          ac->GetBufferSize(&frames);
          per = (REFERENCE_TIME)(10000.0 * 1000 * frames / fx.Format.nSamplesPerSec + 0.5);
          ac->Release(); ac = nullptr;
          if (FAILED(dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&ac))) { err = "activate"; return false; }
          hr = ac->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, per, per, &fx.Format, nullptr);
        }
        if (SUCCEEDED(hr)) exclusive = true;
        else {   // scheda occupata da un altro programma in esclusivo, o rifiutata: si ripiega sul condiviso
          ac->Release(); ac = nullptr;
          if (FAILED(dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&ac))) { err = "activate"; return false; }
          char b[64]; snprintf(b, sizeof b, "esclusivo rifiutato 0x%08lx", (unsigned long)hr); err = b;
        }
      } else err = "nessun formato esclusivo";
    }
    if (!exclusive) {
      WAVEFORMATEX* mix = nullptr;
      if (FAILED(ac->GetMixFormat(&mix))) { err = "mix format"; return false; }
      memcpy(&fx, mix, std::min<size_t>(sizeof(fx), sizeof(WAVEFORMATEX) + mix->cbSize));
      hr = ac->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, 0, 0, mix, nullptr);
      CoTaskMemFree(mix);
      if (FAILED(hr)) { err = "initialize"; return false; }
    }
    ac->SetEventHandle(ev);
    ac->GetBufferSize(&frames);
    hr = ac->GetService(__uuidof(IAudioRenderClient), (void**)&rc);
    if (FAILED(hr)) { err = "render client"; return false; }
    if (SUCCEEDED(ac->GetService(__uuidof(IAudioClock), (void**)&clk))) { UINT64 f = 0; clk->GetFrequency(&f); clkFreq = (double)f; }
    sr = fx.Format.nSamplesPerSec;
    isFloat = fx.Format.wFormatTag == WAVE_FORMAT_IEEE_FLOAT ||
              (fx.Format.wFormatTag == WAVE_FORMAT_EXTENSIBLE && fx.SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);
    REFERENCE_TIME lat = 0; ac->GetStreamLatency(&lat);
    // esclusivo: un periodo di buffer + latenza del flusso; condiviso: buffer intero + latenza del flusso
    if (exclusive) { periodMs = 1000.0 * frames / sr; latencyMs = periodMs + lat / 10000.0; }
    else { periodMs = defP / 10000.0; latencyMs = 1000.0 * frames / sr + lat / 10000.0; }
    return true;
  }
  int channels() const { return fx.Format.nChannels; }
  void write(BYTE* dst, const float* lr, UINT32 n) const {
    int ch = channels(), bits = fx.Format.wBitsPerSample;
    for (UINT32 i = 0; i < n; i++) for (int c = 0; c < ch; c++) {
      float x = c < 2 ? lr[i * 2 + c] : 0.f;
      x = std::max(-1.f, std::min(1.f, x));
      size_t o = (size_t)i * ch + c;
      if (isFloat) ((float*)dst)[o] = x;
      else if (bits == 32) ((int32_t*)dst)[o] = (int32_t)(x * 2147483000.0);
      else ((int16_t*)dst)[o] = (int16_t)(x * 32767.f);
    }
  }
  void close() {
    if (ac) ac->Stop();
    if (clk) clk->Release();
    if (rc) rc->Release();
    if (ac) ac->Release();
    if (ev) CloseHandle(ev);
    if (dev) dev->Release();
    clk = nullptr; rc = nullptr; ac = nullptr; ev = nullptr; dev = nullptr;
  }
};

static IMMDevice* findDevice(const std::string& id, EDataFlow flow = eRender) {
  IMMDeviceEnumerator* en = nullptr;
  CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator), (void**)&en);
  if (!en) return nullptr;
  IMMDevice* d = nullptr;
  if (id.empty() || id == "-" || id == "default") en->GetDefaultAudioEndpoint(flow, eConsole, &d);
  else en->GetDevice(toWide(id).c_str(), &d);
  en->Release();
  return d;
}

// uscite (devices) o ingressi (capdevices)
static void listDevices(EDataFlow flow = eRender) {
  IMMDeviceEnumerator* en = nullptr;
  CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator), (void**)&en);
  IMMDeviceCollection* col = nullptr;
  en->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &col);
  IMMDevice* def = nullptr; en->GetDefaultAudioEndpoint(flow, eConsole, &def);
  LPWSTR defId = nullptr; if (def) def->GetId(&defId);
  UINT n = 0; col->GetCount(&n);
  std::string out = flow == eCapture ? "E capdevices [" : "E devices [";
  for (UINT i = 0; i < n; i++) {
    IMMDevice* d = nullptr; col->Item(i, &d);
    LPWSTR id = nullptr; d->GetId(&id);
    IPropertyStore* ps = nullptr; d->OpenPropertyStore(STGM_READ, &ps);
    PROPVARIANT pv; PropVariantInit(&pv); ps->GetValue(PKEY_Device_FriendlyName, &pv);
    if (i) out += ",";
    out += "{\"id\":\"" + jsonEsc(toUtf8(id)) + "\",\"name\":\"" + jsonEsc(toUtf8(pv.pwszVal ? pv.pwszVal : L"")) + "\",\"default\":" +
           (defId && wcscmp(defId, id) == 0 ? "true" : "false") + "}";
    PropVariantClear(&pv); ps->Release(); CoTaskMemFree(id); d->Release();
  }
  out += "]";
  if (defId) CoTaskMemFree(defId);
  if (def) def->Release();
  col->Release(); en->Release();
  emit("%s", out.c_str());
}

// ---------------------------------------------------------------- il motore
static const int NDECK = 4;   // deck A, B, C, D

// CATTURA: ultimi secondi dell'audio di un deck (dopo EQ e filtri, prima di cuffia e fader), per copiarli in un pad
struct Tap {
  static constexpr double SEC = 16;
  std::vector<float> b; size_t cap = 0, w = 0;   // w: campioni stereo scritti in tutto
  void init(size_t frames) { cap = frames; b.assign(frames * 2, 0.f); w = 0; }
  inline void put(float l, float r) { const size_t i = (w % cap) * 2; b[i] = l; b[i + 1] = r; ++w; }
  void copyLast(size_t n, std::vector<float>& out) const {
    n = std::min(n, std::min(w, cap));
    out.resize(n * 2);
    const size_t start = w - n;
    for (size_t j = 0; j < n; j++) { const size_t i = ((start + j) % cap) * 2; out[2 * j] = b[i]; out[2 * j + 1] = b[i + 1]; }
  }
};

struct Engine {
  Deck deck[NDECK];
  Tap tap[NDECK];
  Strip strip[NDECK];
  StemFx sfx[NDECK][STEM_N];           // un effetto per ogni parte STEMS di ogni deck
  Pad pads[16];
  PadFx padFx;
  Seq seq;
  Preview pv;
  Smooth master, hpCue, hpMst, hpVol, sampler, splitK, booth, mcue;
  BeatFx bfx;
  // ingressi MIC e AUX: arrivano da un thread di cattura già ricampionati (stereo interleaved);
  // si leggono con passo adattivo, così la coda resta a ~30 ms anche se gli orologi delle schede differiscono
  struct InRead {
    bool primed = false; double frac = 0; float a[2] = {0, 0}, b[2] = {0, 0};
    void reset() { primed = false; frac = 0; a[0] = a[1] = b[0] = b[1] = 0; }
    double rate(const Spsc<float>& ring, double target) {
      const double fill = (double)ring.size() / 2;
      if (!primed) primed = fill >= target;
      return 1 + std::max(-0.003, std::min(0.003, (fill - target) / target * 0.01));
    }
    inline void next(Spsc<float>& ring, double step, float& l, float& r) {
      if (!primed) { l = r = 0; return; }
      l = a[0] + (b[0] - a[0]) * (float)frac; r = a[1] + (b[1] - a[1]) * (float)frac;
      frac += step;
      while (frac >= 1) {
        frac -= 1; a[0] = b[0]; a[1] = b[1];
        if (ring.size() >= 2) { ring.pop(b[0]); ring.pop(b[1]); } else { b[0] = b[1] = 0; primed = false; }
      }
    }
  };
  Spsc<float> micRing{48000 * 2}, auxRing{48000 * 2};
  std::atomic<bool> micOn{false}, auxOn{false};
  InRead micRd, auxRd;
  Smooth micVol, micHi, micLow, auxVol;
  std::atomic<bool> talkOver{false};
  Biquad micLs, micHs;
  float micEnv = 0, duckG = 1;
  std::atomic<int> inState{0};         // bit 0: dal microfono arrivano dati, bit 1: dall'AUX
  std::atomic<float> micPeak{0};       // livello del microfono (per la spia del mixer)
  // BOOTH: copia del master per le casse della consolle, su un'altra scheda
  Spsc<float> boothRing{48000 * 2};
  std::atomic<bool> boothOut{false};
  std::atomic<float> mPeakL{0}, mPeakR{0};
  float limG = 1;
  Spsc<Cmd> cmds{4096};
  Spsc<Cmd> pvCmds{64};                // brani del preascolto caricati a parte (un thread alla volta, sotto g_pvMx)
  double sr = 48000;
  double toneT = -1, toneF = 440; bool toneCue = false;
  Spsc<float> recRing{48000 * 2 * 4};
  std::atomic<bool> recOn{false};
  Spsc<float> cueRing{48000 * 2};
  std::atomic<bool> cueOut{false};
  std::atomic<bool> outMute{false};
  std::atomic<int> padMask{0};        // pad del sampler che stanno suonando   // scheda muta ma registrazione attiva (prove automatiche)
  std::vector<float> dl, dr, cl, cr, ml, mr, sbL, sbR, sfL, sfR;   // sbL/sbR: bus dei pad del sampler; sfL/sfR: invii a eco e riverbero
  // allineamento casse/cuffie: il master viene ritardato di alignFrames perché arrivi insieme alla cuffia
  std::atomic<double> devLatMs{0};     // latenza misurata della scheda master (media)
  std::atomic<int> alignFrames{0};
  std::vector<float> dline; int dlW = 0;
  static const int DL_FRAMES = 16384;

  Output out;
  std::thread audioTh;
  std::atomic<bool> running{false};
  std::atomic<bool> lost{false};       // prova: come se la scheda fosse stata staccata (comando lose)
  std::atomic<int64_t> xruns{0};

  void init(double s) {
    sr = s;
    for (int i = 0; i < NDECK; i++) { strip[i].init(sr); deck[i].outSr = sr; deck[i].sg.init(sr); for (auto& x : sfx[i]) x.init(sr); }
    seq.vol.init(seq.vol.target.load(), sr);
    master.init(0.85f * 0.85f * 1.2f, sr); hpCue.init(std::cos(0.25f * (float)PI / 2), sr); hpMst.init(std::sin(0.25f * (float)PI / 2), sr);
    hpVol.init(0.8f * 0.8f * 1.5f, sr); sampler.init(0.64f, sr); padFx.init(sr); splitK.init(0, sr); booth.init(0.5f, sr); mcue.init(0, sr);
    bfx.init(sr);
    for (auto& t : tap) t.init((size_t)(Tap::SEC * sr));
    micVol.init(0, sr); micHi.init(0, sr, 15); micLow.init(0, sr, 15); auxVol.init(0, sr);
    micRd.reset(); auxRd.reset(); micEnv = 0; duckG = 1;
    for (auto* v : {&dl, &dr, &cl, &cr, &ml, &mr, &sbL, &sbR, &sfL, &sfR}) v->assign(8192, 0.f);
    dline.assign((size_t)DL_FRAMES * 2, 0.f); dlW = 0;
  }

  void apply(const Cmd& c) {
    Deck* d = c.d >= 0 && c.d < NDECK ? &deck[c.d] : nullptr;
    switch (c.t) {
      case C_TRACK:
        d->dropStretch();
        d->trk = c.trk ? *c.trk : nullptr;
        delete c.trk;
        d->stems = nullptr;   // le parti del brano precedente non valgono più (il thread dei comandi le tiene vive)
        d->st.setTrack(d->trk);
        d->pos = 0; d->playing = false; d->scr = SCR_NONE; d->loopOn = false; d->ended = 0;
        d->publish();
        break;
      case C_PLAY: if (d->scr == SCR_NONE) { d->ended = 0; d->setPlaying(true); } break;
      case C_PAUSE: if (d->scr == SCR_NONE) d->setPlaying(false); break;
      case C_SEEK: if (d->trk && d->scr == SCR_NONE) d->seek(c.a * d->trk->sr); break;
      case C_LOOP:
        if (c.a < 0 || !d->trk) d->loopOn = false;
        else { d->loopOn = true; d->loopIn = c.a * d->trk->sr; d->loopOut = c.b * d->trk->sr; d->wrapLoop(d->pos); }
        if (d->playing && d->keylock && d->scr == SCR_NONE) d->requestStretch(d->pos);
        break;
      case C_SCR_START:
        if (!d->trk) break;
        // si parte da dove il brano suona ora (posizione esatta del motore); se si riprende il disco
        // durante il rilascio si mantiene anche la velocità
        if (d->scr == SCR_NONE) d->vel = 0;
        d->dropStretch();
        d->playing = false; d->ramping = false; d->rampMul = 1;
        d->target = d->pos;
        d->scr = SCR_HAND;
        d->gateGain = d->gate == 0 ? 1 : 0;
        break;
      case C_SCR_MOVE:
        if (d->trk && d->scr != SCR_NONE) d->target = std::max(0.0, std::min((double)d->trk->frames - 2, d->target + c.a * d->trk->sr));
        if (d->scr == SCR_OFF || d->scr == SCR_MOTOR) d->scr = SCR_HAND;
        break;
      case C_SCR_END:
        if (d->scr == SCR_NONE) break;
        if (c.a == 2) { d->scr = SCR_NONE; d->vel = 0; d->setPlaying(true); }   // SLIP: si riparte subito (poi arriva il salto)
        else if (c.a > 0) { d->scr = SCR_MOTOR; d->motorRate = d->rate.load(); }
        else d->scr = SCR_OFF;
        break;
      case C_SCR_GATE: d->gate = (int)c.a; break;
      case C_REV:
        d->reverse = c.a > 0;
        if (d->playing && d->scr == SCR_NONE && !d->ramping) { if (d->stretchable()) d->requestStretch(d->pos); else d->dropStretch(); }
        break;
      case C_RAMP: d->startRamp(c.a, c.b, c.c); break;
      case C_PAD_TRACK: pads[c.d].trk = c.trk ? *c.trk : nullptr; delete c.trk; pads[c.d].playing = false; break;
      case C_PAD_PLAY: if (pads[c.d].trk) { pads[c.d].pos = 0; pads[c.d].playing = true; pads[c.d].loop = c.a > 0; pads[c.d].rate = c.b; pads[c.d].gain = (float)c.c; pads[c.d].fx = (float)c.e; } break;
      case C_PAD_STOP: pads[c.d].playing = false; break;
      case C_CAP: {   // c.d: pad, c.b: deck, c.a: secondi
        const int k = (int)c.b;
        if (k < 0 || k >= NDECK) break;
        auto t = std::make_shared<Track>();
        tap[k].copyLast((size_t)(c.a * sr), t->pcm);
        t->frames = (int64_t)(t->pcm.size() / 2); t->sr = sr;
        pads[c.d].trk = t; pads[c.d].playing = false;
        break;
      }
      case C_TONE: toneT = 0; toneCue = c.a > 0; toneF = toneCue ? 660 : 440; break;
      case C_STEMS: d->stems = c.stm ? *c.stm : nullptr; delete c.stm; d->st.setStems(d->stems); break;
      case C_SEQ_TRACK: seq.snd[c.d] = c.trk ? *c.trk : nullptr; delete c.trk; seq.v[c.d].on = seq.tail[c.d].on = false; break;
      case C_SEQ_CLOCK: seq.t0 = c.a; seq.b0 = c.b; seq.len = std::max(1e-3, c.c); break;
      case C_PV_TRACK:
        if ((int)c.b < pv.gen) { delete c.trk; break; }   // superato da uno stop o da un altro brano chiesto dopo
        pv.gen = (int)c.b; pv.trk = c.trk ? *c.trk : nullptr; delete c.trk; pv.pos = 0; pv.playing = false; pv.fade = 0; pv.posSec.store(0); break;
      case C_PV_PLAY: if (pv.trk) pv.playing = true; break;
      case C_PV_PAUSE: pv.playing = false; break;
      case C_PV_SEEK: if (pv.trk) { pv.pos = std::clamp(c.a * pv.trk->sr, 0.0, std::max(0.0, (double)pv.trk->frames - 2)); pv.fade = 0; } break;
    }
  }

  // sequencer: il tempo segue il deck scelto se suona (posizione interpolata nel blocco), altrimenti
  // prosegue col BPM interno senza salti di fase; i suoni vanno nel master e, con CUE, in cuffia
  void runSeq(int n, const double* dpos0) {
    if (!seq.on.load(std::memory_order_relaxed)) {
      seq.primed = false; seq.step.store(-1, std::memory_order_relaxed);
      for (int r = 0; r < Seq::ROWS; r++) seq.v[r].on = seq.tail[r].on = false;
      for (int i = 0; i < n; i++) seq.vol.next();
      return;
    }
    const int src = seq.src.load(std::memory_order_relaxed);
    const Deck* dk = src >= 0 && src < NDECK ? &deck[src] : nullptr;
    const bool follow = dk && dk->trk && dk->playing && dk->scr == SCR_NONE && !dk->reverse.load(std::memory_order_relaxed);
    const double p0 = follow ? dpos0[src] : 0, p1 = follow ? dk->pos : 0;
    const double dsr = follow ? dk->trk->sr : 1;
    // un salto dentro il blocco (loop, seek): niente interpolazione, si usa la posizione finale
    const bool jump = follow && (p1 < p0 || p1 - p0 > n * 8.0 * dk->srr());
    const bool cue = seq.cue.load(std::memory_order_relaxed);
    const float fadeStep = 1.f / (0.003f * (float)sr);
    for (int i = 0; i < n; i++) {
      double nb = NAN;
      if (follow) {
        const double tt = (jump ? p1 : p0 + (p1 - p0) * (i + 1) / n) / dsr;
        nb = seq.b0 + (tt - seq.t0) / seq.len;
      }
      seq.clock(nb, sr);
      float l = 0, r = 0;
      for (int k = 0; k < Seq::ROWS; k++) {
        const Track* t = seq.snd[k].get();
        if (!t) continue;
        const double st = t->sr / sr;
        if (seq.v[k].on) seq.voice(seq.v[k], *t, st, l, r, 0);
        if (seq.tail[k].on) seq.voice(seq.tail[k], *t, st, l, r, fadeStep);
      }
      const float g = seq.vol.next();
      ml[i] += l * g; mr[i] += r * g;
      if (cue) { cl[i] += l * g; cr[i] += r * g; }
    }
    seq.step.store((int)(((seq.next - 1) % Seq::STEPS + Seq::STEPS) % Seq::STEPS), std::memory_order_relaxed);
  }

  // preascolto: lettura con interpolazione lineare al passo del file, solo nel bus cuffia
  void runPreview(int n) {
    const Track* t = pv.trk.get();
    if (!t) { pv.stPlaying.store(0, std::memory_order_relaxed); return; }
    if (pv.playing || pv.fade > 0) {
      const double st = t->sr / sr;
      const float fstep = 1.f / (0.003f * (float)sr);
      float pk = 0;
      for (int i = 0; i < n; i++) {
        pv.fade = pv.playing ? std::min(1.f, pv.fade + fstep) : std::max(0.f, pv.fade - fstep);
        if (!pv.playing && pv.fade <= 0) break;
        const int64_t i0 = (int64_t)pv.pos;
        if (i0 + 1 >= t->frames) { pv.playing = false; pv.fade = 0; pv.pos = (double)t->frames; pv.ended.store(1, std::memory_order_relaxed); break; }
        const float fr = (float)(pv.pos - (double)i0);
        const float* a = &t->pcm[(size_t)i0 * 2];
        const float l = (a[0] + (a[2] - a[0]) * fr) * pv.fade, r = (a[1] + (a[3] - a[1]) * fr) * pv.fade;
        cl[i] += l; cr[i] += r;
        pk = std::max(pk, std::max(std::fabs(l), std::fabs(r)));
        pv.pos += st;
      }
      if (pk > pv.peak.load(std::memory_order_relaxed)) pv.peak.store(pk, std::memory_order_relaxed);
    }
    pv.posSec.store(pv.pos / t->sr, std::memory_order_relaxed);
    pv.stPlaying.store(pv.playing ? 1 : 0, std::memory_order_relaxed);
  }

  // un periodo di audio: n frame stereo
  void process(float* outLR, int n) {
    Cmd c; while (pvCmds.pop(c)) apply(c); while (cmds.pop(c)) apply(c);   // prima il brano del preascolto, poi i comandi arrivati dopo
    if ((int)dl.size() < n) return;
    std::fill(cl.begin(), cl.begin() + n, 0.f); std::fill(cr.begin(), cr.begin() + n, 0.f);
    std::fill(ml.begin(), ml.begin() + n, 0.f); std::fill(mr.begin(), mr.begin() + n, 0.f);
    bfx.block();
    const int bfxCh = bfx.ch.load(std::memory_order_relaxed);
    double dpos0[NDECK];   // per il tempo del sequencer
    for (int k = 0; k < NDECK; k++) dpos0[k] = deck[k].pos;
    for (int k = 0; k < NDECK; k++) {
      Strip& s = strip[k];
      int want = 0;
      for (int j = 0; j < STEM_N; j++) { sfx[k][j].block(n, s.color.time.target.load(std::memory_order_relaxed)); if (sfx[k][j].route) want |= 1 << j; }
      deck[k].renderBlock(dl.data(), dr.data(), n, want);
      for (int j = 0; j < STEM_N; j++) {
        if (!(want >> j & 1)) continue;
        const float *wl = &deck[k].w[(size_t)j * 2 * Deck::WN], *wr = wl + Deck::WN;
        for (int i = 0; i < n; i++) { float l = wl[i], r = wr[i]; sfx[k][j].run(l, r); dl[i] += l; dr[i] += r; }
      }
      s.coeffs(n);
      float pk = 0;
      for (int i = 0; i < n; i++) {
        float t = s.trim.next();
        float l = dl[i] * t, r = dr[i] * t;
        l = s.bh.run(0, s.bm.run(0, s.bl.run(0, l))); r = s.bh.run(1, s.bm.run(1, s.bl.run(1, r)));
        l = s.fl.run(0, s.fh.run(0, l)); r = s.fl.run(1, s.fh.run(1, r));
        s.color.run(l, r);
        s.eo.run(l, r);
        tap[k].put(l, r);
        if (bfxCh == k) bfx.run(l, r);
        pk = std::max(pk, std::max(std::abs(l), std::abs(r)));
        float cg = s.cue.next();
        cl[i] += l * cg; cr[i] += r * cg;
        float g = s.fader.next() * s.xf.next();
        ml[i] += l * g; mr[i] += r * g;
      }
      if (pk > s.peak.load(std::memory_order_relaxed)) s.peak.store(pk, std::memory_order_relaxed);
    }
    std::fill(sbL.begin(), sbL.begin() + n, 0.f); std::fill(sbR.begin(), sbR.begin() + n, 0.f);
    std::fill(sfL.begin(), sfL.begin() + n, 0.f); std::fill(sfR.begin(), sfR.begin() + n, 0.f);
    for (auto& p : pads) {
      if (!p.playing || !p.trk) continue;
      const float* pcm = p.trk->pcm.data(); double st = p.trk->sr / sr * p.rate;
      for (int i = 0; i < n; i++) {
        if (p.pos >= (double)p.trk->frames - 1) { if (p.loop) p.pos = 0; else { p.playing = false; break; } }
        float l, r; readCubic(pcm, p.trk->frames, p.pos, l, r);
        sbL[i] += l * p.gain; sbR[i] += r * p.gain;
        const float sendG = p.gain * p.fx; sfL[i] += l * sendG; sfR[i] += r * sendG;
        p.pos += st;
      }
    }
    padFx.block();
    for (int i = 0; i < n; i++) { padFx.run(sbL[i], sbR[i], sfL[i], sfR[i]); const float sv = sampler.next(); ml[i] += sbL[i] * sv; mr[i] += sbR[i] * sv; }
    int pm = 0; for (int k = 0; k < 16; k++) if (pads[k].playing) pm |= 1 << k;
    padMask.store(pm, std::memory_order_relaxed);
    runSeq(n, dpos0);
    runPreview(n);
    if (toneT >= 0) {
      for (int i = 0; i < n; i++) {
        double t = toneT + (double)i / sr;
        if (t > 0.75) { toneT = -2; break; }
        float env = (float)(t < 0.02 ? t / 0.02 : t > 0.6 ? std::max(0.0, (0.7 - t) / 0.1) : 1.0) * 0.3f;
        float x = env * (float)std::sin(2 * PI * toneF * t);
        if (toneCue) { cl[i] += x; cr[i] += x; } else { ml[i] += x; mr[i] += x; }
      }
      if (toneT >= 0) toneT += (double)n / sr; else toneT = -1;
    }
    // AUX (stereo, livello) e microfono (mono, EQ HI/LOW, livello) con TALK OVER: quando si parla
    // la musica (deck, sampler e AUX) scende di 18 dB
    const bool micIn = micOn.load(std::memory_order_relaxed), auxIn = auxOn.load(std::memory_order_relaxed);
    if (micIn || auxIn) {
      if (micIn) { micLs.lowShelf(sr, 100, micLow.target.load()); micHs.highShelf(sr, 10000, micHi.target.load()); }
      const double target = 0.03 * sr;
      const double mStep = micIn ? micRd.rate(micRing, target) : 1, aStep = auxIn ? auxRd.rate(auxRing, target) : 1;
      const bool talk = talkOver.load(std::memory_order_relaxed);
      const float envRel = (float)std::exp(-1.0 / (0.25 * sr)), duckAtt = (float)(1 - std::exp(-1.0 / (0.01 * sr))), duckRel = (float)(1 - std::exp(-1.0 / (0.3 * sr)));
      for (int i = 0; i < n; i++) {
        float l, r;
        if (auxIn) { auxRd.next(auxRing, aStep, l, r); const float av = auxVol.next(); ml[i] += l * av; mr[i] += r * av; }
        float m = 0;
        if (micIn) { micRd.next(micRing, mStep, l, r); m = micHs.run(0, micLs.run(0, (l + r) * 0.5f)) * micVol.next(); }
        micEnv = std::max(std::abs(m), micEnv * envRel);
        const float want = talk && micEnv > 0.03f ? 0.125f : 1.f;
        duckG += (want - duckG) * (want < duckG ? duckAtt : duckRel);
        ml[i] = ml[i] * duckG + m; mr[i] = mr[i] * duckG + m;
      }
      if (micEnv > micPeak.load(std::memory_order_relaxed)) micPeak.store(micEnv, std::memory_order_relaxed);
    } else { duckG = 1; micEnv = 0; }
    inState.store((micIn && micRd.primed ? 1 : 0) | (auxIn && auxRd.primed ? 2 : 0), std::memory_order_relaxed);
    // master con limiter (-1,5 dB, attacco ~2 ms, rilascio ~120 ms), cuffia, split, booth
    const float thr = 0.841f, att = (float)(1 - std::exp(-1.0 / (0.002 * sr))), rel = (float)(1 - std::exp(-1.0 / (0.12 * sr)));
    const bool cueDev = cueOut.load(), rec = recOn.load(), mute = outMute.load(), boothDev = boothOut.load();
    float mL = 0, mR = 0;
    for (int i = 0; i < n; i++) {
      if (bfxCh == NDECK) bfx.run(ml[i], mr[i]);
      float g = master.next();
      float l = ml[i] * g, r = mr[i] * g;
      float pk = std::max(std::abs(l), std::abs(r));
      float want = pk * limG > thr ? thr / std::max(pk, 1e-9f) : 1.f;
      limG += (want - limG) * (want < limG ? att : rel);
      l *= limG; r *= limG;
      float hc = hpCue.next(), hm = hpMst.next(), hv = hpVol.next(), mc = mcue.next();   // MASTER CUE: il master entra nel preascolto
      float hl = ((cl[i] + l * mc) * hc + l * hm) * hv, hr = ((cr[i] + r * mc) * hc + r * hm) * hv;
      float bv = booth.next();
      if (boothDev) { float m = mute ? 0.f : bv; boothRing.push(l * m); boothRing.push(r * m); }
      float sk = splitK.next();
      // split: master mono a sinistra, cuffia mono a destra
      outLR[i * 2] = l * (1 - sk) + (l + r) * 0.5f * sk;
      outLR[i * 2 + 1] = r * (1 - sk) + (hl + hr) * 0.5f * sk;
      mL = std::max(mL, std::abs(l)); mR = std::max(mR, std::abs(r));
      if (cueDev) { float m = mute ? 0.f : 1.f; cueRing.push(hl * m); cueRing.push(hr * m); }
      if (rec) { recRing.push(l); recRing.push(r); }
    }
    if (const int D = alignFrames.load(std::memory_order_relaxed)) {
      for (int i = 0; i < n; i++) {
        float* w = &dline[(size_t)dlW * 2];
        const float* rd = &dline[(size_t)((dlW - D + DL_FRAMES) % DL_FRAMES) * 2];
        w[0] = outLR[i * 2]; w[1] = outLR[i * 2 + 1];
        outLR[i * 2] = rd[0]; outLR[i * 2 + 1] = rd[1];
        dlW = (dlW + 1) % DL_FRAMES;
      }
    }
    if (mute) std::fill(outLR, outLR + (size_t)n * 2, 0.f);
    if (mL > mPeakL.load()) mPeakL = mL;
    if (mR > mPeakR.load()) mPeakR = mR;
  }

  bool start(const std::string& devId, bool exclusive, double wantMs) {
    stop();
    IMMDevice* d = findDevice(devId);
    if (!d) { emit("E open fail \"dispositivo non trovato\""); return false; }
    out = Output();
    if (!out.open(d, exclusive, wantMs)) { out.close(); emit("E open fail \"%s\"", out.err.c_str()); return false; }
    init(out.sr);
    lost = false;
    // key lock: il thread nuovo deve partire da dove il brano è adesso, non dal punto dell'ultimo salto
    for (auto& dk : deck) { if (dk.st.active.load()) dk.requestStretch(dk.pos); dk.st.start(); }
    running = true;
    audioTh = std::thread([this] { audioLoop(); });
    LPWSTR id = nullptr;   // quale scheda è: con "predefinita" l'app non lo saprebbe
    if (SUCCEEDED(d->GetId(&id)) && id) { emit("E master %s", toUtf8(id).c_str()); CoTaskMemFree(id); }
    emit("E open ok %s %.0f %u %.2f %.2f \"%s\"", out.exclusive ? "exclusive" : "shared", out.sr, out.frames, out.periodMs, out.latencyMs, out.err.c_str());
    return true;
  }

  void stop() {
    if (!running) return;
    running = false;
    if (audioTh.joinable()) audioTh.join();
    for (auto& dk : deck) dk.st.stop();
    out.close();
  }

  void audioLoop() {
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    DWORD task = 0;
    HANDLE h = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
    if (h) AvSetMmThreadPriority(h, AVRT_PRIORITY_CRITICAL);
    // numeri piccolissimi (denormali) trattati come zero: le code degli effetti spenti (REVERB, ECHO) e le rampe che
    // scendono verso zero ci finiscono dentro, e su questi numeri la CPU è fino a 100 volte più lenta (buchi nell'audio)
    _mm_setcsr(_mm_getcsr() | 0x8040);   // FTZ (bit 15) e DAZ (bit 6)
    std::vector<float> lr((size_t)out.frames * 2 + 16);
    BYTE* buf = nullptr;
    if (SUCCEEDED(out.rc->GetBuffer(out.frames, &buf))) { out.rc->ReleaseBuffer(out.frames, AUDCLNT_BUFFERFLAGS_SILENT); out.written += out.frames; }
    out.ac->Start();
    double lat = -1;
    LARGE_INTEGER qf, t0, t1; QueryPerformanceFrequency(&qf);
    const double budget = out.exclusive ? 1000.0 * out.frames / out.sr : 10.0;
    int waits = 0;
    bool gone = false;
    while (running) {
      if (gone || lost) { emit("E lost master"); break; }   // i deck restano fermi dove sono finché l'app non riapre una scheda
      if (WaitForSingleObject(out.ev, 200) != WAIT_OBJECT_0) { xruns++; gone = ++waits >= LOST_WAITS; continue; }
      waits = 0;
      QueryPerformanceCounter(&t0);
      UINT32 n = out.frames;
      if (!out.exclusive) { UINT32 pad = 0; gone = devGone(out.ac->GetCurrentPadding(&pad)); if (gone) continue; n = out.frames - pad; }
      if (!n) continue;
      if (lr.size() < (size_t)n * 2) lr.resize((size_t)n * 2);
      process(lr.data(), (int)n);
      const HRESULT hr = out.rc->GetBuffer(n, &buf);
      if (SUCCEEDED(hr)) { out.write(buf, lr.data(), n); out.rc->ReleaseBuffer(n, 0); out.written += n; }
      gone = devGone(hr);
      const double q = out.queuedMs();
      lat = lat < 0 ? q : lat + (q - lat) * 0.01;
      devLatMs.store(lat, std::memory_order_relaxed);
      QueryPerformanceCounter(&t1);
      // calcolo più lungo del periodo = buco nell'audio: si conta
      if (1000.0 * (t1.QuadPart - t0.QuadPart) / qf.QuadPart > budget * 0.95) xruns++;
    }
    out.ac->Stop();
    if (h) AvRevertMmThreadCharacteristics(h);
    CoUninitialize();
  }
};

static Engine g;
// preascolto: numero dell'ultima richiesta (pload/punload) e brani tenuti vivi fuori dal thread audio
static std::mutex g_pvMx;
static std::atomic<int> g_pvGen{0};
static std::shared_ptr<Track> g_pvKeep, g_pvKeepOld;

// ---------------------------------------------------------------- cuffia su seconda scheda
// Le due schede hanno orologi diversi: la lettura scorre a velocità leggermente variabile per tenere
// la coda al livello voluto (ricampionamento adattivo), così non si accumula ritardo né si svuota.
// La cuffia arriva comunque un po' dopo le casse (coda + buffer della scheda): il motore misura i due
// ritardi veri e ritarda il master della differenza, così casse e cuffia suonano insieme.
// La stessa uscita secondaria serve anche il BOOTH (senza allineamento: la consolle non deve aspettare la cuffia).
struct CueOut {
  Spsc<float>& ring; std::atomic<bool>& flag; const bool align; const char* tag;
  Output o; std::thread th; std::atomic<bool> run{false}; std::string id;
  std::atomic<int> under{0};           // volte che la coda si è svuotata (buco udibile)
  std::atomic<bool> lost{false};       // prova: come se la scheda fosse stata staccata
  CueOut(Spsc<float>& r, std::atomic<bool>& f, bool al, const char* t) : ring(r), flag(f), align(al), tag(t) {}
  void start(const std::string& devId) {
    stop();
    id = devId;
    if (id.empty() || id == "-") { emit("E %s off", tag); return; }
    IMMDevice* d = findDevice(id);
    o = Output();
    // master in esclusivo: anche la cuffia in esclusivo con lo stesso periodo, così il ritardo da compensare è piccolo
    if (!d || !o.open(d, g.out.exclusive, g.out.periodMs)) { o.close(); emit("E %s fail \"%s\"", tag, o.err.c_str()); return; }
    { float x; while (ring.pop(x)) {} }
    flag = true; run = true; lost = false;
    th = std::thread([this] { loop(); });
    emit("E %s ok %s %.0f %.2f", tag, o.exclusive ? "exclusive" : "shared", o.sr, o.latencyMs);
  }
  void stop() {
    if (!run) return;
    run = false; if (th.joinable()) th.join(); o.close(); flag = false;
    if (align) { g.alignFrames = 0; emit("E align 0"); }
  }
  void loop() {
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    DWORD task = 0; HANDLE h = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
    if (h) AvSetMmThreadPriority(h, AVRT_PRIORITY_CRITICAL);
    std::vector<float> lr;
    double frac = 0; float a[2] = {0, 0}, b[2] = {0, 0};
    const double ratio = g.sr / o.sr;
    // coda in campioni L+R del master: in esclusivo un periodo per scheda più un margine contro i ritardi dei thread
    const double targetFill = o.exclusive ? (o.frames * ratio + g.out.frames + 64) * 2 : (double)(o.frames + 512) * 2;
    BYTE* buf = nullptr;
    if (o.exclusive && SUCCEEDED(o.rc->GetBuffer(o.frames, &buf))) { o.rc->ReleaseBuffer(o.frames, AUDCLNT_BUFFERFLAGS_SILENT); o.written += o.frames; }
    bool primed = false;
    double cueMs = -1;
    LARGE_INTEGER qf, last, now; QueryPerformanceFrequency(&qf); QueryPerformanceCounter(&last);
    o.ac->Start();
    int waits = 0;
    bool gone = false;
    while (run) {
      if (gone || lost) { flag = false; if (align) g.alignFrames = 0; emit("E lost %s", tag); break; }
      if (WaitForSingleObject(o.ev, 200) != WAIT_OBJECT_0) { gone = ++waits >= LOST_WAITS; continue; }
      waits = 0;
      UINT32 n = o.frames;
      if (!o.exclusive) { UINT32 pad = 0; gone = devGone(o.ac->GetCurrentPadding(&pad)); if (gone) continue; n = o.frames - pad; }
      if (!n) continue;
      lr.resize((size_t)n * 2);
      // coda troppo piena (avvio della scheda, o un intoppo): si scarta subito l'eccesso invece di smaltirlo in decine di secondi
      if (ring.size() > targetFill * 2) { size_t drop = (size_t)((ring.size() - targetFill) / 2) * 2; float x; while (drop-- && ring.pop(x)) {} }
      const double fill = (double)ring.size();
      if (!primed) primed = fill >= targetFill;   // si parte con la coda già piena: niente vuoti all'inizio
      if (!primed) std::fill(lr.begin(), lr.end(), 0.f);
      else {
        double step = ratio * (1 + std::max(-0.003, std::min(0.003, (fill - targetFill) / targetFill * 0.01)));
        for (UINT32 i = 0; i < n; i++) {
          lr[i * 2] = a[0] + (b[0] - a[0]) * (float)frac; lr[i * 2 + 1] = a[1] + (b[1] - a[1]) * (float)frac;
          frac += step;
          while (frac >= 1) { frac -= 1; a[0] = b[0]; a[1] = b[1]; float l, r; if (ring.pop(l) && ring.pop(r)) { b[0] = l; b[1] = r; } else under++; }
        }
      }
      const HRESULT hr = o.rc->GetBuffer(n, &buf);
      if (SUCCEEDED(hr)) { o.write(buf, lr.data(), n); o.rc->ReleaseBuffer(n, 0); o.written += n; }
      gone = devGone(hr);
      if (!primed) continue;
      // ritardo della cuffia = tempo medio in coda + audio in attesa nella scheda
      const double ms = (fill + ring.size()) * 0.5 * 1000.0 / (2 * g.sr) + o.queuedMs();
      cueMs = cueMs < 0 ? ms : cueMs + (ms - cueMs) * 0.01;
      QueryPerformanceCounter(&now);
      if (align && now.QuadPart - last.QuadPart > qf.QuadPart) {     // una volta al secondo: si riallinea se è cambiato più di 1 ms
        last = now;
        const int D = (int)std::lround(std::max(0.0, cueMs - g.devLatMs.load()) * g.sr / 1000);
        const int want = std::min(D, Engine::DL_FRAMES - 1);
        if (std::abs(want - g.alignFrames.load()) > g.sr / 1000) { g.alignFrames = want; emit("E align %.2f %.2f %.2f", 1000.0 * want / g.sr, cueMs, g.devLatMs.load()); }
      }
    }
    o.ac->Stop();
    if (h) AvRevertMmThreadCharacteristics(h);
    CoUninitialize();
  }
};
static CueOut g_cue(g.cueRing, g.cueOut, true, "cueout");
static CueOut g_booth(g.boothRing, g.boothOut, false, "boothout");

// ---------------------------------------------------------------- ingressi MIC e AUX (WASAPI condiviso, cattura)
// Il thread porta tutto in stereo (un ingresso mono va su entrambi i lati) e ricampiona alla frequenza
// del motore; il thread audio legge con passo adattivo per seguire l'orologio della scheda d'ingresso.
struct LineIn {
  Spsc<float>& ring; std::atomic<bool>& on; const char* tag;
  std::thread th; std::atomic<bool> run{false}; std::string id;
  std::atomic<bool> lost{false};       // prova: come se il dispositivo fosse stato staccato
  LineIn(Spsc<float>& r, std::atomic<bool>& o, const char* t) : ring(r), on(o), tag(t) {}
  void start(const std::string& devId) {
    stop();
    id = devId;
    if (id.empty() || id == "-") { emit("E %s off", tag); return; }
    run = true; lost = false;
    th = std::thread([this] { loop(); });
  }
  void stop() { if (!run) return; run = false; if (th.joinable()) th.join(); on = false; }
  void loop() {
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    IMMDevice* d = findDevice(id, eCapture);
    IAudioClient* ac = nullptr; IAudioCaptureClient* cc = nullptr; WAVEFORMATEX* mix = nullptr;
    HANDLE ev = CreateEvent(nullptr, FALSE, FALSE, nullptr);
    bool ok = d && SUCCEEDED(d->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)&ac)) && SUCCEEDED(ac->GetMixFormat(&mix)) &&
              SUCCEEDED(ac->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, 100000, 0, mix, nullptr)) &&
              SUCCEEDED(ac->SetEventHandle(ev)) && SUCCEEDED(ac->GetService(__uuidof(IAudioCaptureClient), (void**)&cc));
    if (ok) {
      const WAVEFORMATEXTENSIBLE* fx = (const WAVEFORMATEXTENSIBLE*)mix;
      const bool isFloat = mix->wFormatTag == WAVE_FORMAT_IEEE_FLOAT || (mix->wFormatTag == WAVE_FORMAT_EXTENSIBLE && fx->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);
      const int ch = mix->nChannels, bits = mix->wBitsPerSample;
      const double step = mix->nSamplesPerSec / g.sr;   // campioni d'ingresso per campione del motore
      emit("E %s ok %u", tag, (unsigned)mix->nSamplesPerSec);
      { float x; while (ring.pop(x)) {} }
      on = true;
      ac->Start();
      double frac = 0; float prev[2] = {0, 0};
      while (run) {
        // niente eventi non vuol dire staccato (un ingresso può tacere): si chiede alla scheda
        WaitForSingleObject(ev, 200);
        UINT32 pk = 0;
        if (lost || devGone(cc->GetNextPacketSize(&pk))) { emit("E lost %s", tag); break; }
        while (run && SUCCEEDED(cc->GetNextPacketSize(&pk)) && pk) {
          BYTE* data = nullptr; UINT32 n = 0; DWORD fl = 0;
          if (FAILED(cc->GetBuffer(&data, &n, &fl, nullptr, nullptr))) break;
          auto at = [&](size_t o) { return isFloat ? ((const float*)data)[o] : bits == 32 ? ((const int32_t*)data)[o] / 2147483648.f : ((const int16_t*)data)[o] / 32768.f; };
          for (UINT32 i = 0; i < n; i++) {
            float x[2] = {0, 0};
            if (!(fl & AUDCLNT_BUFFERFLAGS_SILENT)) { x[0] = at((size_t)i * ch); x[1] = ch > 1 ? at((size_t)i * ch + 1) : x[0]; }
            while (frac <= 1) {
              ring.push(prev[0] + (x[0] - prev[0]) * (float)frac);
              ring.push(prev[1] + (x[1] - prev[1]) * (float)frac);
              frac += step;
            }
            frac -= 1; prev[0] = x[0]; prev[1] = x[1];
          }
          cc->ReleaseBuffer(n);
        }
      }
      ac->Stop();
    } else emit("E %s fail", tag);
    on = false;
    if (cc) cc->Release();
    if (ac) ac->Release();
    if (mix) CoTaskMemFree(mix);
    if (d) d->Release();
    CloseHandle(ev);
    CoUninitialize();
  }
};
static LineIn g_mic(g.micRing, g.micOn, "micin");
static LineIn g_aux(g.auxRing, g.auxOn, "auxin");

// ---------------------------------------------------------------- registrazione (WAV float 32)
// Oltre 4 GB (circa 3 ore a 48 kHz) le misure non stanno più in un WAV: il file diventa RF64, lo stesso formato con le
// misure a 64 bit. L'intestazione si aggiorna ogni 2 s: se il programma muore, il file si legge fino a lì.
struct Recorder {
  int64_t limit = 0xFFFFFFFFll - 1024; // byte oltre i quali serve RF64 (le prove lo abbassano)
  std::atomic<int64_t> fill{0};        // prova: campioni di silenzio da aggiungere tutti insieme
  std::thread th; std::atomic<bool> run{false}; std::string path; int64_t frames = 0;
  void start(const std::string& p) {
    stop();
    path = p; frames = 0;
    { float x; while (g.recRing.pop(x)) {} }
    run = true; g.recOn = true;
    th = std::thread([this] { loop(); });
    emit("E rec started");
  }
  void stop() {
    if (!run) return;
    g.recOn = false; run = false;
    if (th.joinable()) th.join();
    emit("E rec stopped %lld \"%s\"", (long long)frames, jsonEsc(path).c_str());
  }
  void loop() {
    FILE* f = _wfopen(toWide(path).c_str(), L"wb");
    if (!f) { emit("E rec fail"); g.recOn = false; return; }
    const double sr = g.sr;              // la frequenza del file: se si passa a una scheda diversa si ricampiona
    auto hdr = [&](int64_t fr) {
      const uint64_t data = (uint64_t)fr * 8, riff = data + 72, count = (uint64_t)fr;
      const bool big = (int64_t)data > limit;
      auto u32 = [&](uint32_t v) { fwrite(&v, 4, 1, f); };
      auto u16 = [&](uint16_t v) { fwrite(&v, 2, 1, f); };
      _fseeki64(f, 0, SEEK_SET);
      fwrite(big ? "RF64" : "RIFF", 1, 4, f); u32(big ? 0xFFFFFFFFu : (uint32_t)riff); fwrite("WAVE", 1, 4, f);
      // 28 byte riservati: vuoti in un WAV normale, le misure a 64 bit in un RF64
      const uint64_t z = 0;
      fwrite(big ? "ds64" : "JUNK", 1, 4, f); u32(28);
      fwrite(big ? &riff : &z, 8, 1, f); fwrite(big ? &data : &z, 8, 1, f); fwrite(big ? &count : &z, 8, 1, f); u32(0);
      fwrite("fmt ", 1, 4, f); u32(16); u16(3); u16(2); u32((uint32_t)sr); u32((uint32_t)sr * 8); u16(8); u16(32);
      fwrite("data", 1, 4, f); u32(big ? 0xFFFFFFFFu : (uint32_t)data);
      _fseeki64(f, 0, SEEK_END);
      fflush(f);
    };
    hdr(0);
    std::vector<float> buf(16384), rs;
    double frac = 0; float a[2] = {0, 0}, b[2] = {0, 0};
    int64_t saved = 0;
    bool full = false;
    auto put = [&](const float* d, size_t k) {
      if (full) return;
      if (fwrite(d, sizeof(float), k, f) == k) { frames += (int64_t)k / 2; return; }
      full = true; clearerr(f); emit("E recfull");      // disco pieno: resta valido quello già scritto
    };
    for (;;) {
      bool more = run.load();
      size_t k = 0; float x;
      while (k < buf.size() && g.recRing.pop(x)) buf[k++] = x;
      k &= ~(size_t)1;
      const double step = g.sr / sr;
      if (k && step == 1) put(buf.data(), k);
      else if (k) {
        rs.clear();
        for (size_t i = 0; i < k; i += 2) {
          a[0] = b[0]; a[1] = b[1]; b[0] = buf[i]; b[1] = buf[i + 1];
          while (frac < 1) { rs.push_back(a[0] + (b[0] - a[0]) * (float)frac); rs.push_back(a[1] + (b[1] - a[1]) * (float)frac); frac += step; }
          frac -= 1;
        }
        put(rs.data(), rs.size());
      }
      for (int64_t n = fill.exchange(0); n > 0 && !full; n -= (int64_t)buf.size() / 2) { std::fill(buf.begin(), buf.end(), 0.f); put(buf.data(), buf.size()); }
      if (frames - saved > (int64_t)(sr * 2)) { hdr(frames); saved = frames; }
      if (!more && !k) break;
      if (k < buf.size()) Sleep(10);
    }
    hdr(frames);
    fclose(f);
  }
};
static Recorder g_rec;

// ---------------------------------------------------------------- comandi da stdin
static int deckIdx(const std::string& s) { return s == "B" ? 1 : s == "C" ? 2 : s == "D" ? 3 : 0; }
// Primo piano (Impostazioni → «Non lasciare il primo piano agli altri programmi»): porta davanti la finestra di
// Dawnset quando un altro programma se l'è presa. Dall'interfaccia win.focus() non basta, Windows non lo dà; ci si
// aggancia all'input della finestra che ha il primo piano e a quella di Dawnset, poi la si porta davanti. Vero se dopo
// ce l'ha lei
static bool bringToFront(HWND w) {
  if (!w || !IsWindow(w)) return false;
  const HWND fg = GetForegroundWindow();
  const DWORD me = GetCurrentThreadId(), fgT = fg ? GetWindowThreadProcessId(fg, nullptr) : 0, wT = GetWindowThreadProcessId(w, nullptr);
  if (fgT && fgT != me) AttachThreadInput(me, fgT, TRUE);
  if (wT && wT != me) AttachThreadInput(me, wT, TRUE);
  BringWindowToTop(w);
  SetForegroundWindow(w);
  SetFocus(w);
  if (wT && wT != me) AttachThreadInput(me, wT, FALSE);
  if (fgT && fgT != me) AttachThreadInput(me, fgT, FALSE);
  return GetForegroundWindow() == w;
}

static std::string rest(std::istringstream& is) { std::string r; std::getline(is, r); size_t p = r.find_first_not_of(' '); return p == std::string::npos ? "" : r.substr(p); }

static void setParam(const std::string& name, float v) {
  if (name.size() > 2 && name[0] >= 'A' && name[0] < 'A' + NDECK && name[1] == '.') {
    Strip* s = &g.strip[name[0] - 'A'];
    std::string p = name.substr(2);
    if (p == "trim") s->trim.target = v; else if (p == "fader") s->fader.target = v; else if (p == "xf") s->xf.target = v;
    else if (p == "cue") s->cue.target = v; else if (p == "eqlow") s->eqLow.target = v; else if (p == "eqmid") s->eqMid.target = v;
    else if (p == "eqhigh") s->eqHigh.target = v; else if (p == "hpf") s->hpf.target = v; else if (p == "lpf") s->lpf.target = v;
    else if (p == "color") s->color.color.target = v; else if (p == "ctype") s->color.type = (int)v;
    else if (p == "cparam") s->color.param.target = v; else if (p == "ctime") s->color.time.target = v;
    else if (p == "eo") s->eo.on = v > 0.5f; else if (p == "eotime") s->eo.time.target = v;
    else if (p.size() == 5 && p.compare(0, 4, "stem") == 0 && p[4] >= '0' && p[4] < '0' + STEM_N) {
      Deck& dk = g.deck[name[0] - 'A'];
      const float nv = std::max(0.f, std::min(1.5f, v));
      if (dk.stemT[p[4] - '0'].exchange(nv) != nv) dk.stemChanged = true;
    }
    else if (p.size() > 5 && p.compare(0, 3, "sfx") == 0 && p[3] >= '0' && p[3] < '0' + STEM_N) {   // effetto di una parte: A.sfx0.on / .type / .amt
      StemFx& x = g.sfx[name[0] - 'A'][p[3] - '0'];
      const std::string q = p.substr(5);
      if (q == "on") x.on = v > 0.5f; else if (q == "amt") x.amt = std::max(0.f, std::min(1.f, v));
      else if (q == "beats") x.beats = std::max(0.0625f, std::min(16.f, v));
      else if (q == "type") x.type = std::max(0, std::min((int)StemFx::TYPES - 1, (int)v));
    }
    return;
  }
  if (name.compare(0, 4, "seq.") == 0) {
    std::string p = name.substr(4);
    if (p == "on") g.seq.on = v > 0.5f; else if (p == "cue") g.seq.cue = v > 0.5f; else if (p == "vol") g.seq.vol.target = v;
    else if (p == "src") g.seq.src = (int)v; else if (p == "bpm") g.seq.bpm = std::max(20.f, std::min(300.f, v));
    else if (p == "swing") g.seq.swing = std::max(0.f, std::min(0.5f, v));
    else if (p.size() == 2 && p[0] == 'g' && p[1] >= '0' && p[1] < '0' + Seq::ROWS) g.seq.rowVol[p[1] - '0'] = std::max(0.f, v);
    return;
  }
  if (name.compare(0, 4, "bfx.") == 0) {
    std::string p = name.substr(4);
    if (p == "type") g.bfx.type = (int)v; else if (p == "ch") g.bfx.ch = (int)v; else if (p == "on") g.bfx.on = v > 0.5f;
    else if (p == "depth") g.bfx.depth.target = v; else if (p == "time") g.bfx.time.target = v;
    return;
  }
  if (name == "master") g.master.target = v; else if (name == "hpcue") g.hpCue.target = v; else if (name == "hpmst") g.hpMst.target = v;
  else if (name == "hpvol") g.hpVol.target = v; else if (name == "sampler") g.sampler.target = v;
  else if (name == "sfx.echo") g.padFx.echo.target = v; else if (name == "sfx.rev") g.padFx.rev.target = v;
  else if (name == "sfx.echoT") g.padFx.echoT.target = v; else if (name == "sfx.filt") g.padFx.filt = v;
  else if (name == "split") g.splitK.target = v; else if (name == "outmute") g.outMute = v > 0.5f;
  else if (name == "booth") g.booth.target = v; else if (name == "mcue") g.mcue.target = v;
  else if (name == "mic.vol") g.micVol.target = v; else if (name == "mic.hi") g.micHi.target = v; else if (name == "mic.low") g.micLow.target = v;
  else if (name == "mic.talk") g.talkOver = v > 0.5f; else if (name == "aux.vol") g.auxVol.target = v;
}

int main() {
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  timeBeginPeriod(1);   // Sleep(1) dura davvero ~1 ms (altrimenti fino a 15,6 ms)
  setvbuf(stdout, nullptr, _IOFBF, 1 << 16);
  _setmode(_fileno(stdin), _O_BINARY);
  g.init(48000);
  emit("E hello 1");
  std::atomic<bool> alive{true};
  // stato a 100 Hz: posizioni, riproduzione, scratch, livelli, buchi audio
  std::thread status([&] {
    LARGE_INTEGER qf, t0, t; QueryPerformanceFrequency(&qf); QueryPerformanceCounter(&t0);
    while (alive) {
      Sleep(10);
      if (!g.running) continue;
      QueryPerformanceCounter(&t);
      double now = (double)(t.QuadPart - t0.QuadPart) / qf.QuadPart;
      char line[512];
      int k = snprintf(line, sizeof line, "S %.4f", now);
      for (int i = 0; i < 2; i++) {
        Deck& d = g.deck[i];
        k += snprintf(line + k, sizeof line - k, " %c %.5f %d %d %.4f", 'A' + i, d.posSec.load(), d.stPlaying.load(), d.stScr.load(), g.strip[i].peak.exchange(0));
        if (d.ended.exchange(0)) emit("E ended %c", 'A' + i);
      }
      snprintf(line + k, sizeof line - k, " M %.4f %.4f %lld R %d %d P %d C %d I %d %.4f Q %d", g.mPeakL.exchange(0), g.mPeakR.exchange(0), (long long)g.xruns.load(), g.deck[0].restarts.load(), g.deck[1].restarts.load(), g.padMask.load(), g_cue.under.load(), g.inState.load(), g.micPeak.exchange(0), g.seq.step.load());
      k = (int)strlen(line);
      snprintf(line + k, sizeof line - k, " V %.5f %d %.4f", g.pv.posSec.load(), g.pv.stPlaying.load(), g.pv.peak.exchange(0));
      if (g.pv.ended.exchange(0)) emit("E pended");
      emit("%s", line);
      // S2: deck C e D, stesso formato dei campi di A e B
      char line2[256];
      int k2 = snprintf(line2, sizeof line2, "S2 %.4f", now);
      for (int i = 2; i < NDECK; i++) {
        Deck& d = g.deck[i];
        k2 += snprintf(line2 + k2, sizeof line2 - k2, " %c %.5f %d %d %.4f", 'A' + i, d.posSec.load(), d.stPlaying.load(), d.stScr.load(), g.strip[i].peak.exchange(0));
        if (d.ended.exchange(0)) emit("E ended %c", 'A' + i);
      }
      emit("%s", line2);
    }
  });

  // tiene vivi i brani: quello caricato e il precedente (che il thread audio potrebbe ancora usare);
  // così la memoria non si libera mai nel thread audio. Lo stesso per le parti degli STEMS.
  std::map<std::string, std::shared_ptr<Track>> keep;
  std::map<std::string, std::shared_ptr<Stems>> keepStems;
  char buf[8192];
  while (fgets(buf, sizeof buf, stdin)) {
    std::string line = buf;
    while (!line.empty() && (line.back() == '\n' || line.back() == '\r')) line.pop_back();
    std::istringstream is(line);
    std::string cmd; is >> cmd;
    if (cmd.empty()) continue;
    if (cmd == "quit") break;
    else if (cmd == "devices") listDevices();
    else if (cmd == "capdevices") listDevices(eCapture);
    else if (cmd == "open") {
      int ex = 1; double ms = 3; is >> ex >> ms; g.start(rest(is), ex != 0, ms);
      if (g_cue.run) g_cue.start(g_cue.id);   // la cuffia segue modo e periodo del nuovo master, e si riallinea
      if (g_booth.run) g_booth.start(g_booth.id);
      if (g_mic.run) g_mic.start(g_mic.id);   // il ricampionamento degli ingressi dipende dalla frequenza del master
      if (g_aux.run) g_aux.start(g_aux.id);
    }
    else if (cmd == "cueout") g_cue.start(rest(is));
    else if (cmd == "boothout") g_booth.start(rest(is));
    else if (cmd == "micin") g_mic.start(rest(is));
    else if (cmd == "auxin") g_aux.start(rest(is));
    else if (cmd == "rev") { std::string d; int on = 0; is >> d >> on; Cmd c{C_REV, deckIdx(d)}; c.a = on; g.cmds.push(c); }
    else if (cmd == "ramp") { std::string d; Cmd c{C_RAMP, 0}; is >> d >> c.a >> c.b >> c.c; c.d = deckIdx(d); g.cmds.push(c); }
    else if (cmd == "set") { std::string n; float v = 0; is >> n >> v; setParam(n, v); }
    else if (cmd == "rate") { std::string d; double r = 1; is >> d >> r; g.deck[deckIdx(d)].rate = r; }
    else if (cmd == "keylock") { std::string d; int on = 1; is >> d >> on; g.deck[deckIdx(d)].keylock = on != 0; }
    else if (cmd == "load" || cmd == "sload" || cmd == "seqload") {
      std::string d; double sr = 48000; is >> d >> sr; std::string p = rest(is);
      auto t = loadPcm(p, sr);
      if (!t) { emit("E loadfail %s", d.c_str()); continue; }
      const bool isDeck = cmd == "load";
      std::string slot = (isDeck ? "deck" : cmd == "sload" ? "pad" : "seq") + d;
      keep[slot + "_old"] = keep[slot];
      keep[slot] = t;
      if (isDeck) { keepStems[d + "_old"] = keepStems[d]; keepStems[d] = nullptr; }
      Cmd c{isDeck ? C_TRACK : cmd == "sload" ? C_PAD_TRACK : C_SEQ_TRACK, isDeck ? deckIdx(d) : std::stoi(d) & (cmd == "sload" ? 15 : 7)};
      c.trk = new std::shared_ptr<Track>(t);
      g.cmds.push(c);
      emit("E loaded %s %lld %.4f", d.c_str(), (long long)t->frames, t->frames / t->sr);
    }
    else if (cmd == "stems") {
      // stems A <file.stm> carica le parti del brano nel deck; stems A - le toglie
      std::string d; is >> d; std::string p = rest(is);
      std::shared_ptr<Stems> s;
      if (!p.empty() && p != "-") {
        s = loadStems(p);
        const auto& t = keep["deck" + d];
        if (!s || !t || std::llabs(s->frames - t->frames) > 4) { emit("E stems %s fail", d.c_str()); continue; }
      }
      keepStems[d + "_old"] = keepStems[d];
      keepStems[d] = s;
      Cmd c{C_STEMS, deckIdx(d)};
      c.stm = new std::shared_ptr<Stems>(s);
      g.cmds.push(c);
      emit("E stems %s %s", d.c_str(), s ? "ok" : "off");
    }
    else if (cmd == "seqpat") { int r = 0; unsigned m = 0; is >> r >> m; g.seq.pat[r & 7] = m & 0xffffu; }
    else if (cmd == "seqclock") { Cmd c{C_SEQ_CLOCK, 0}; is >> c.a >> c.b >> c.c; g.cmds.push(c); }
    else if (cmd == "pplay") g.cmds.push(Cmd{C_PV_PLAY, 0});
    else if (cmd == "ppause") g.cmds.push(Cmd{C_PV_PAUSE, 0});
    else if (cmd == "pseek") { double s = 0; is >> s; Cmd c{C_PV_SEEK, 0}; c.a = s; g.cmds.push(c); }
    else if (cmd == "pload") {
      // preascolto: il file si legge in un thread a parte, così i comandi dei deck non aspettano; vale solo l'ultima
      // richiesta (un'altra o uno stop arrivati dopo la superano). I brani restano vivi in g_pvKeep: la memoria non si
      // libera mai nel thread audio.
      std::string d; double sr = 48000; is >> d >> sr; std::string p = rest(is);
      const int id = ++g_pvGen;
      std::thread([d, sr, p, id] {
        auto t = loadPcm(p, sr);
        std::lock_guard<std::mutex> lk(g_pvMx);
        if (id != g_pvGen.load()) return;
        if (!t) { emit("E loadfail %s", d.c_str()); return; }
        g_pvKeepOld = g_pvKeep; g_pvKeep = t;
        Cmd c{C_PV_TRACK, 0}; c.b = id; c.trk = new std::shared_ptr<Track>(t);
        if (!g.pvCmds.push(c)) { delete c.trk; emit("E loadfail %s", d.c_str()); return; }
        emit("E loaded %s %lld %.4f", d.c_str(), (long long)t->frames, t->frames / t->sr);
      }).detach();
    }
    else if (cmd == "punload") { Cmd c{C_PV_TRACK, 0}; c.b = ++g_pvGen; g.cmds.push(c); }
    else if (cmd == "unload") { std::string d; is >> d; Cmd c{C_TRACK, deckIdx(d)}; g.cmds.push(c); }
    else if (cmd == "play" || cmd == "pause") { std::string d; is >> d; g.cmds.push(Cmd{cmd == "play" ? C_PLAY : C_PAUSE, deckIdx(d)}); }
    else if (cmd == "seek") { std::string d; double s = 0; is >> d >> s; Cmd c{C_SEEK, deckIdx(d)}; c.a = s; g.cmds.push(c); }
    else if (cmd == "loop") {
      std::string d, a; is >> d >> a; Cmd c{C_LOOP, deckIdx(d)};
      if (a == "off" || a.empty()) c.a = -1; else { c.a = std::stod(a); is >> c.b; }
      g.cmds.push(c);
    }
    else if (cmd == "scr_start") { std::string d; is >> d; g.cmds.push(Cmd{C_SCR_START, deckIdx(d)}); }
    else if (cmd == "scr_move") { std::string d; double s = 0; is >> d >> s; Cmd c{C_SCR_MOVE, deckIdx(d)}; c.a = s; g.cmds.push(c); }
    else if (cmd == "scr_end") { std::string d; int wp = 0; is >> d >> wp; Cmd c{C_SCR_END, deckIdx(d)}; c.a = wp; g.cmds.push(c); }
    else if (cmd == "scr_gate") { std::string d, m; is >> d >> m; Cmd c{C_SCR_GATE, deckIdx(d)}; c.a = m == "rev" ? 1 : m == "fwd" ? 2 : 0; g.cmds.push(c); }
    else if (cmd == "splay") {
      // splay pad loop velocità guadagno (velocità e guadagno facoltativi: predefiniti 1 e 1)
      // splay pad loop velocità guadagno invio (eco e riverbero, 0…1): i valori mancanti valgono 1, 1, 0
      int p = 0, lp = 0; double rate = 1, gain = 1, fx = 0; is >> p >> lp;
      if (!(is >> rate) || rate <= 0) rate = 1;
      if (!(is >> gain) || gain < 0) gain = 1;
      if (!(is >> fx) || fx < 0) fx = 0;
      Cmd c{C_PAD_PLAY, p & 15}; c.a = lp; c.b = rate; c.c = gain; c.e = fx; g.cmds.push(c);
    }
    else if (cmd == "sstop") { int p = 0; is >> p; g.cmds.push(Cmd{C_PAD_STOP, p & 15}); }
    else if (cmd == "cap") {
      // cap deck secondi pad: copia gli ultimi secondi che suonano sul deck nel pad del sampler
      std::string d; double s = 8; int p = 0; is >> d >> s >> p;
      Cmd c{C_CAP, p & 15}; c.a = std::min(std::max(s, 0.1), (double)Tap::SEC); c.b = deckIdx(d); g.cmds.push(c);
    }
    else if (cmd == "tone") { std::string w; is >> w; Cmd c{C_TONE, 0}; c.a = w == "cue"; g.cmds.push(c); }
    else if (cmd == "rec_start") g_rec.start(rest(is));
    else if (cmd == "rec_stop") g_rec.stop();
    // per le prove: scheda "staccata" senza toccare il cavo (master, cueout, boothout, micin, auxin), registrazioni enormi
    else if (cmd == "lose") {
      const std::string w = rest(is);
      (w == "cueout" ? g_cue.lost : w == "boothout" ? g_booth.lost : w == "micin" ? g_mic.lost : w == "auxin" ? g_aux.lost : g.lost) = true;
    }
    else if (cmd == "front") { unsigned long long h = 0; is >> h; emit("E front %d", bringToFront((HWND)(uintptr_t)h) ? 1 : 0); }
    else if (cmd == "rec_test") { double sec = 0; is >> g_rec.limit >> sec; g_rec.fill = (int64_t)(sec * g.sr); }
    else emit("E unknown \"%s\"", jsonEsc(cmd).c_str());
  }
  alive = false;
  g_rec.stop();
  g_mic.stop();
  g_aux.stop();
  g_booth.stop();
  g_cue.stop();
  g.stop();
  status.join();
  return 0;
}
