// Markdown semplice in HTML, per mostrare nell'app i file di testo (componenti di terze parti, privacy) senza i segni
// # ** ` *: titoli, paragrafi, elenchi (- e 1.), grassetto, corsivo, codice, blocchi ``` preformattati.
// Il testo viene sempre ripulito dall'HTML prima: un file non può aggiungere tag veri.
// come escapeHtml di util.js, che qui non si importa perché usa document (le prove girano in node)
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const inline = (s) => escapeHtml(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^\w*])\*([^\s*][^*]*?)\*(?![\w*])/g, '$1<em>$2</em>');

// la finestra mostra già il titolo: se la prima riga del file è lo stesso titolo (# …) si toglie, con le righe vuote dopo
export function withoutTitle(text, title) {
  const m = /^\uFEFF?#\s+(.+?)\s*\r?\n(\s*\r?\n)*/.exec(text);
  return m && m[1].trim().toLowerCase() === String(title).trim().toLowerCase() ? text.slice(m[0].length) : text;
}

export function mdToHtml(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [], list = null, code = null;
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    para = []; list = null;
  };
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line)) { out.push(`<pre>${escapeHtml(code.join('\n'))}</pre>`); code = null; } else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flush(); code = []; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { flush(); const n = Math.min(h[1].length + 2, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }
    const li = /^\s*(?:([-*])|(\d+)\.)\s+(.*)$/.exec(line);
    if (li) {
      const tag = li[1] ? 'ul' : 'ol';
      if (para.length || (list && list.tag !== tag)) flush();
      if (!list) list = { tag, items: [] };
      list.items.push(li[3]);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    if (list) flush();
    para.push(line);
  }
  if (code) out.push(`<pre>${escapeHtml(code.join('\n'))}</pre>`);
  flush();
  return out.join('\n');
}
