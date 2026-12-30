"""STEMS di Dawnset: separa un brano in voce, basso, batteria (e strumenti) con Demucs v4 (htdemucs).

Uso: python stems.py [--envelopes] <ingresso.f32> <uscita>
  ingresso: PCM float 32 stereo interleaved a 48 kHz (la cache di decodifica di Dawnset)
  uscita:   int16 interleaved a 6 canali con lo stesso numero di frame: voce L R, basso L R, batteria L R.
            Gli strumenti non si salvano: sono il resto (brano - voce - basso - batteria), così con tutte
            le parti accese si sente esattamente il brano originale.
  con --envelopes: invece dell'audio scrive solo gli inviluppi RMS di basso e batteria (usati dall'analisi dei mix:
            un .stm di un'ora sarebbe circa 2 GB). Float32 little-endian, 2 righe una dopo l'altra: basso[n] poi
            batteria[n], RMS a 150 al secondo (hop di 320 campioni a 48 kHz), n = frames // 320.
Sullo standard output: righe "P <0..1>" di avanzamento, alla fine "OK <secondi> <cuda|cpu>".
"""
import os
import sys
import time

import julius
import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

SR = 48000


def envelopes(src, dst, t0):
    """Solo gli inviluppi di basso e batteria, a blocchi: un mix di ore non sta in memoria (né sulla scheda video) tutto
    insieme. Il PCM si legge con memmap, ogni blocco (circa 60 s) ha qualche secondo di margine da una parte e
    dall'altra che poi si scarta; dell'audio separato non resta nulla."""
    hop = SR // 150                                            # 320 campioni = un valore di inviluppo
    frames = os.path.getsize(src) // 8
    n = frames // hop
    pcm = np.memmap(src, dtype="<f4", mode="r", shape=(frames * 2,)).reshape(frames, 2)
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    cores = os.cpu_count() or 4
    torch.set_num_threads(2 if dev == "cuda" else max(1, cores // 2))
    print("P 0.000", flush=True)
    model = get_model("htdemucs")
    model.eval()
    msr = model.samplerate
    block = max(1, int(float(os.environ.get("DAWNSET_ENV_BLOCK_SEC") or os.environ.get("CUELINE_ENV_BLOCK_SEC", "60")) * 150))   # in valori di inviluppo
    pad = 4 * 150                                              # margine: 4 s
    env = np.zeros((2, n), dtype="<f4")
    for a in range(0, n, block):
        b = min(n, a + block)
        lo, hi = max(0, a - pad), min(n, b + pad)
        x = torch.from_numpy(np.array(pcm[lo * hop: min(frames, hi * hop)]).T.copy()).to(dev)
        y = julius.resample_frac(x, SR, msr)
        ref = y.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8
        y = (y - mean) / std
        with torch.no_grad():
            out = apply_model(model, y[None], device=dev, split=True, overlap=0.25, progress=False)[0]
        out = out * std + mean
        names = list(model.sources)
        z = julius.resample_frac(out[[names.index("bass"), names.index("drums")]].reshape(4, -1), msr, SR)
        need = (hi - lo) * hop
        z = torch.nn.functional.pad(z, (0, max(0, need - z.shape[-1])))[:, :need]
        m = z.reshape(2, 2, -1).mean(1)                        # basso, batteria (media dei due canali)
        e = m.reshape(2, hi - lo, hop).pow(2).mean(-1).sqrt().cpu().numpy()
        env[:, a:b] = e[:, a - lo: b - lo]
        del x, y, out, z, m
        print(f"P {0.02 + 0.97 * b / max(1, n):.3f}", flush=True)
    env.tofile(dst)
    if dev == "cuda":
        print(f"MEM {torch.cuda.max_memory_allocated() / 1e6:.0f} MB", flush=True)
    print("P 1.000", flush=True)
    print(f"OK {time.time() - t0:.1f} {dev}", flush=True)


def main():
    args = [a for a in sys.argv[1:] if a != "--envelopes"]
    env_only = len(args) != len(sys.argv) - 1
    src, dst = args[0], args[1]
    t0 = time.time()
    if env_only:
        return envelopes(src, dst, t0)
    pcm = np.fromfile(src, dtype="<f4")
    frames = pcm.size // 2
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    # in sottofondo mentre si suona: con la scheda video bastano pochi thread, senza se ne lascia metà agli altri
    cores = os.cpu_count() or 4
    torch.set_num_threads(2 if dev == "cuda" else max(1, cores // 2))
    print("P 0.000", flush=True)

    model = get_model("htdemucs")
    model.eval()
    msr = model.samplerate
    x = torch.from_numpy(pcm[: frames * 2].reshape(frames, 2).T.copy()).to(dev)
    y = julius.resample_frac(x, SR, msr)
    # normalizzazione come in demucs.separate
    ref = y.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    y = (y - mean) / std
    total = y.shape[-1]
    seg = int(msr * float(getattr(model, "segment", 7.8)))

    def progress(d):
        if d.get("state") != "end":
            return
        done = min(1.0, (d.get("segment_offset", 0) + seg) / total)
        p = (d.get("model_idx_in_bag", 0) + done) / max(1, d.get("models", 1))
        print(f"P {0.02 + 0.93 * p:.3f}", flush=True)

    with torch.no_grad():
        out = apply_model(model, y[None], device=dev, split=True, overlap=0.25, progress=False, callback=progress)[0]
    out = out * std + mean                      # (parti, 2, campioni)
    names = list(model.sources)                 # drums, bass, other, vocals
    sel = out[[names.index("vocals"), names.index("bass"), names.index("drums")]]
    z = julius.resample_frac(sel.reshape(6, -1), msr, SR)
    if z.shape[-1] >= frames:
        z = z[:, :frames]
    else:
        z = torch.nn.functional.pad(z, (0, frames - z.shape[-1]))
    a = (z.clamp(-1, 1) * 32767).round().to(torch.int16).T.contiguous().cpu().numpy()
    a.tofile(dst)
    print("P 1.000", flush=True)
    print(f"OK {time.time() - t0:.1f} {dev}", flush=True)


if __name__ == "__main__":
    main()
