// Worker che esegue gli script dei controller di Mixxx (mixxx-script.js). È chiuso: main.js lo serve con regole
// che vietano rete e file (default-src 'none'), e qui non c'è window.api. Parla solo con messaggi:
// entrano { type: 'load' | 'midi' | 'state' | 'stop' | 'ping' }, escono quelli di createRuntime più 'ready' e 'pong'.
import { createRuntime } from './mixxx-script.js';

let rt = null, files = [];
const post = (m) => self.postMessage(m);
const evaluate = (code, globals) => { Object.assign(self, globals); return (0, eval)(code); };

self.onmessage = (e) => {
  const m = e.data || {};
  try {
    if (m.type === 'load') {
      files = m.files || [];
      rt = createRuntime({ evaluate, post });
      post({ type: 'ready', ...rt.load({ files, binds: m.binds, settings: m.settings, id: m.id }) });
    } else if (m.type === 'midi') { if (rt) rt.input(m.data); }
    else if (m.type === 'state') { if (rt) rt.state(m.changes); }
    else if (m.type === 'ping') post({ type: 'pong' });
    else if (m.type === 'stop') { if (rt) rt.stop(files); rt = null; post({ type: 'stopped' }); }
  } catch (err) { post({ type: 'error', text: String((err && err.message) || err) }); }
};
