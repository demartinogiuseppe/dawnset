// Elementi DSP condivisi: parametri con rampa, biquad (RBJ), interpolazione, code senza lock.
#pragma once
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

constexpr double PI = 3.14159265358979323846;

// parametro che raggiunge il valore richiesto con una rampa esponenziale (~10 ms): niente click
struct Smooth {
  std::atomic<float> target{0};
  float v = 0, k = 0.002f;
  void init(float x, double sr, double tauMs = 10) { target = x; v = x; k = (float)(1 - std::exp(-1000.0 / (tauMs * sr))); }
  inline float next() { v += (target.load(std::memory_order_relaxed) - v) * k; return v; }
};

struct Biquad {
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  double z1[2] = {0, 0}, z2[2] = {0, 0};
  inline float run(int c, float x) {
    double y = b0 * x + z1[c];
    z1[c] = b1 * x - a1 * y + z2[c];
    z2[c] = b2 * x - a2 * y;
    return (float)y;
  }
  void norm(double a0) { b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0; }
  void lowShelf(double sr, double f, double db) {
    double A = std::pow(10, db / 40), w = 2 * PI * f / sr, cs = std::cos(w), al = std::sin(w) / 2 * std::sqrt(2.0), sA = 2 * std::sqrt(A) * al;
    b0 = A * ((A + 1) - (A - 1) * cs + sA); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sA);
    double a0 = (A + 1) + (A - 1) * cs + sA; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sA; norm(a0);
  }
  void highShelf(double sr, double f, double db) {
    double A = std::pow(10, db / 40), w = 2 * PI * f / sr, cs = std::cos(w), al = std::sin(w) / 2 * std::sqrt(2.0), sA = 2 * std::sqrt(A) * al;
    b0 = A * ((A + 1) + (A - 1) * cs + sA); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sA);
    double a0 = (A + 1) - (A - 1) * cs + sA; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sA; norm(a0);
  }
  void peaking(double sr, double f, double q, double db) {
    double A = std::pow(10, db / 40), w = 2 * PI * f / sr, al = std::sin(w) / (2 * q), cs = std::cos(w);
    b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; double a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; norm(a0);
  }
  void lowPass(double sr, double f, double q) {
    double w = 2 * PI * f / sr, al = std::sin(w) / (2 * q), cs = std::cos(w);
    b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; double a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; norm(a0);
  }
  void highPass(double sr, double f, double q) {
    double w = 2 * PI * f / sr, al = std::sin(w) / (2 * q), cs = std::cos(w);
    b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; double a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; norm(a0);
  }
  void bandPass(double sr, double f, double q) {   // guadagno 0 dB al centro
    double w = 2 * PI * f / sr, al = std::sin(w) / (2 * q), cs = std::cos(w);
    b0 = al; b1 = 0; b2 = -al; double a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; norm(a0);
  }
};

// interpolazione cubica (Hermite a 4 punti) su audio stereo interleaved
inline void readCubic(const float* pcm, int64_t frames, double pos, float& l, float& r) {
  int64_t i = (int64_t)std::floor(pos);
  float f = (float)(pos - (double)i);
  auto at = [&](int64_t k, int c) -> float { return (k < 0 || k >= frames) ? 0.f : pcm[k * 2 + c]; };
  for (int c = 0; c < 2; c++) {
    float xm = at(i - 1, c), x0 = at(i, c), x1 = at(i + 1, c), x2 = at(i + 2, c);
    float c1 = 0.5f * (x1 - xm), c2 = xm - 2.5f * x0 + 2.f * x1 - 0.5f * x2, c3 = 0.5f * (x2 - xm) + 1.5f * (x0 - x1);
    float y = ((c3 * f + c2) * f + c1) * f + x0;
    if (c == 0) l = y; else r = y;
  }
}

// come readCubic, ma il campione k del canale c lo dà at(k, c) (es. il brano rimescolato dagli STEMS)
template <class F>
inline void readCubicFn(F at, int64_t frames, double pos, float& l, float& r) {
  int64_t i = (int64_t)std::floor(pos);
  float f = (float)(pos - (double)i);
  auto get = [&](int64_t k, int c) -> float { return (k < 0 || k >= frames) ? 0.f : at(k, c); };
  for (int c = 0; c < 2; c++) {
    float xm = get(i - 1, c), x0 = get(i, c), x1 = get(i + 1, c), x2 = get(i + 2, c);
    float c1 = 0.5f * (x1 - xm), c2 = xm - 2.5f * x0 + 2.f * x1 - 0.5f * x2, c3 = 0.5f * (x2 - xm) + 1.5f * (x0 - x1);
    float y = ((c3 * f + c2) * f + c1) * f + x0;
    if (c == 0) l = y; else r = y;
  }
}

// coda a singolo produttore / singolo consumatore
template <typename T>
struct Spsc {
  std::vector<T> buf;
  std::atomic<size_t> head{0}, tail{0};
  explicit Spsc(size_t n = 1024) : buf(n) {}
  bool push(const T& x) {
    size_t h = head.load(std::memory_order_relaxed), n = (h + 1) % buf.size();
    if (n == tail.load(std::memory_order_acquire)) return false;
    buf[h] = x; head.store(n, std::memory_order_release); return true;
  }
  bool pop(T& x) {
    size_t t = tail.load(std::memory_order_relaxed);
    if (t == head.load(std::memory_order_acquire)) return false;
    x = buf[t]; tail.store((t + 1) % buf.size(), std::memory_order_release); return true;
  }
  size_t size() const { size_t h = head.load(std::memory_order_acquire), t = tail.load(std::memory_order_acquire); return (h + buf.size() - t) % buf.size(); }
  size_t free() const { return buf.size() - 1 - size(); }
};
