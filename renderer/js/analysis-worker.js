import { analyzeBands } from './analysis-core.js';

self.onmessage = (e) => {
  const { id, low, mid, high, full, sr } = e.data;
  try {
    const r = analyzeBands({ low, mid, high, full, sr });
    self.postMessage({ id, result: r }, [r.peaks.low.buffer, r.peaks.mid.buffer, r.peaks.high.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
