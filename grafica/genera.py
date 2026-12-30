"""Bozze dell'icona di Cueline: scrive icone/*.svg e, con Chromium di Playwright, i PNG e la tavola di confronto.
   python grafica/genera.py                    rifà bozze e tavola
   python grafica/genera.py 4-linea-cue        in più usa quella bozza come icona dell'app (build/icon.ico)"""
import glob, math, os, pathlib, subprocess, sys, tempfile
QUI = pathlib.Path(__file__).resolve().parent
OUT = QUI / 'icone'
CY, OR, BG, INK = '#22d3ee', '#fb7c3c', '#0f1218', '#08090d'

def quadro(dentro, bg='url(#bg)'):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d2535"/><stop offset="1" stop-color="#0a0c12"/></linearGradient>
<clipPath id="q"><rect x="16" y="16" width="480" height="480" rx="108"/></clipPath></defs>
<g clip-path="url(#q)"><rect width="512" height="512" fill="{bg}"/>
{dentro}
</g></svg>'''

def disco(cx, cy, r, etichetta=CY, solchi=(.88, .76, .64, .52), vinile=INK, riga='#3a4560', bordo='#46526e'):
    s = f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{vinile}" stroke="{bordo}" stroke-width="6"/>'
    s += ''.join(f'<circle cx="{cx}" cy="{cy}" r="{r*k:.1f}" fill="none" stroke="{riga}" stroke-width="4"/>' for k in solchi)
    return s + f'<circle cx="{cx}" cy="{cy}" r="{r*.34:.1f}" fill="{etichetta}"/><circle cx="{cx}" cy="{cy}" r="{r*.055:.1f}" fill="{vinile}"/>'

def arco(cx, cy, r, a, b, col, w):
    p = lambda t: (cx + r*math.cos(math.radians(t)), cy + r*math.sin(math.radians(t)))
    (x1, y1), (x2, y2) = p(a), p(b)
    return f'<path d="M{x1:.1f} {y1:.1f}A{r} {r} 0 {int(abs(b-a)>180)} {int(b>a)} {x2:.1f} {y2:.1f}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round"/>'

def mano(col='#f4f7fb', bordo=INK, dita=((-66, -150), (-22, -186), (22, -176), (64, -136)), w=40):
    """Mano vista dall'alto, polso in basso, origine al centro del palmo: tratti spessi con un bordo che li stacca."""
    def strati(c, extra):
        s = ''.join(f'<path d="M{x*.86:.0f} 20L{x} {y}" stroke="{c}" stroke-width="{w+extra}" stroke-linecap="round" fill="none"/>' for x, y in dita)
        s += f'<path d="M-52 62Q-104 40 -128 -26" stroke="{c}" stroke-width="{w+4+extra}" stroke-linecap="round" fill="none"/>'
        s += f'<path d="M-76 0Q0 -26 76 0L78 60Q72 112 50 134L50 330L-50 330L-50 134Q-76 104 -76 60Z" fill="{c}" stroke="{c}" stroke-width="{extra}" stroke-linejoin="round"/>'
        return s
    return strati(bordo, 26) + strati(col, 0)

IDEE = {}
# 1. la mano aperta sul disco, con gli archi del movimento avanti e indietro
IDEE['1-scratch'] = ('Scratch', 'La mano sul disco, con i due segni del movimento', quadro(
    disco(236, 236, 180) + arco(236, 236, 208, 188, 236, OR, 18) + arco(236, 236, 208, 304, 338, CY, 18)
    + f'<g transform="translate(368 372) rotate(-42) scale(.96)">{mano()}</g>'))
# 2. le dita sono le barre di un equalizzatore
bars = ((-93, -120, CY), (-31, -196, CY), (31, -164, OR), (93, -92, OR))
IDEE['2-mano-equalizzatore'] = ('Mano equalizzatore', 'Le quattro dita sono le barre del suono', quadro(
    disco(256, 214, 236, etichetta='#1a2130', solchi=(.9, .78, .66, .54))
    + '<g transform="translate(262 344)">'
    + f'<path d="M-104 74Q-160 40 -178 -34" stroke="{INK}" stroke-width="76" stroke-linecap="round" fill="none"/>'
    + ''.join(f'<path d="M{x} 0V{y}" stroke="{INK}" stroke-width="74" stroke-linecap="round"/>' for x, y, _ in bars)
    + '<path d="M-104 74Q-160 40 -178 -34" stroke="#f4f7fb" stroke-width="50" stroke-linecap="round" fill="none"/>'
    + ''.join(f'<path d="M{x} 0V{y}" stroke="{c}" stroke-width="50" stroke-linecap="round"/>' for x, y, c in bars)
    + f'<path d="M-94 14H94Q118 14 118 38V80Q112 130 78 150V230H-78V150Q-118 124 -118 80V38Q-118 14 -94 14Z" fill="#f4f7fb"/></g>'))
# 3. due dita spingono il disco, inquadratura stretta
IDEE['3-due-dita'] = ('Due dita', 'Inquadratura stretta: due dita spingono il vinile', quadro(
    disco(150, 372, 330, solchi=(.93, .84, .75, .66, .57, .48))
    + arco(150, 372, 278, -76, -52, OR, 20)
    + '<g fill="none" stroke-linecap="round">'
    + f'<path d="M560 40L338 214M600 150L372 296" stroke="{INK}" stroke-width="118"/>'
    + '<path d="M560 40L338 214M600 150L372 296" stroke="#f4f7fb" stroke-width="88"/>'
    + f'<path d="M352 203L338 214M387 286L372 296" stroke="{CY}" stroke-width="52"/></g>'))
# 4. la "cue line": la linea del punto di partenza taglia il disco
IDEE['4-linea-cue'] = ('Linea di cue', 'Solo disco: la linea luminosa e il triangolo del punto CUE', quadro(
    disco(256, 270, 196, etichetta='#232c3f')
    + arco(256, 270, 150, -84, -20, CY, 22) + arco(256, 270, 112, -80, -36, CY, 14)
    + f'<path d="M256 74V270" stroke="{OR}" stroke-width="20" stroke-linecap="round"/><path d="M214 36H298L256 100Z" fill="{OR}" stroke="{OR}" stroke-width="12" stroke-linejoin="round"/>'
    + f'<circle cx="256" cy="270" r="20" fill="{OR}"/>'))
# 5. la C di Cueline è il disco, la mano la completa
IDEE['5-c-di-cueline'] = ('C di Cueline', 'Il disco forma la C, la mano entra nell\'apertura', quadro(
    arco(236, 256, 158, 42, 318, CY, 76)
    + ''.join(arco(236, 256, r, 42, 318, BG, 5) for r in (142, 158, 174))
    + f'<circle cx="236" cy="256" r="44" fill="{OR}"/><circle cx="236" cy="256" r="9" fill="{INK}"/>'
    + f'<g transform="translate(424 256) rotate(-90) scale(.72)">{mano()}</g>'))
# 6. sagoma piatta a due colori, pensata per le misure piccole
IDEE['6-sagoma'] = ('Sagoma', 'Versione piatta a due colori, per le misure piccole', quadro(
    f'<circle cx="256" cy="226" r="172" fill="{INK}"/><circle cx="256" cy="226" r="124" fill="none" stroke="{CY}" stroke-width="14"/><circle cx="256" cy="226" r="58" fill="{CY}"/>'
    + f'<g transform="translate(352 392) rotate(-34) scale(1.06)">{mano(col="#ffffff", bordo=INK, w=44)}</g>', bg=CY))

def chrome():
    c = sorted(glob.glob(os.path.expandvars(r'%LOCALAPPDATA%\ms-playwright\chromium_headless_shell-*\*\*headless*shell*.exe')))
    return c[-1]

def scatta(html, png, w, h):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
        f = pathlib.Path(t, 'p.html'); f.write_text(html, encoding='utf-8')
        subprocess.run([chrome(), '--headless', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
                        f'--window-size={w},{h}', f'--screenshot={png}', f.as_uri()], check=True, capture_output=True, timeout=60)

if __name__ == '__main__':
    OUT.mkdir(exist_ok=True)
    celle = ''
    for k, (nome, frase, svg) in IDEE.items():
        (OUT / f'{k}.svg').write_text(svg, encoding='utf-8')
        # gli id dei gradienti sono uguali in tutte le bozze: nella tavola si usano come immagini separate
        src = (OUT / f'{k}.svg').as_uri()
        scatta(f'<style>*{{margin:0}}img{{display:block;width:512px}}</style><img src="{src}">', OUT / f'{k}.png', 512, 512)
        mini = ''.join(f'<img src="{src}" width="{n}">' for n in (64, 48, 32, 16))
        celle += f'<div><img src="{src}" width="250"><h2>{k[0]}. {nome}</h2><p>{frase}</p><section>{mini}</section></div>'
    scatta(f'''<style>*{{margin:0;box-sizing:border-box}}body{{background:#e9ecf1;color:#1a2130;font:17px "Segoe UI";padding:36px;display:grid;grid-template-columns:repeat(3,1fr);gap:28px}}
    div{{background:#fff;border-radius:16px;padding:26px}}h2{{font-size:23px;margin-top:14px}}p{{min-height:48px;color:#4d5568}}section{{display:flex;gap:16px;align-items:end;margin-top:12px}}</style>{celle}''', QUI / 'tavola-icone.png', 1200, 1120)
    if len(sys.argv) > 1:
        from PIL import Image
        ico = QUI.parent / 'build' / 'icon.ico'
        ico.parent.mkdir(exist_ok=True)
        Image.open(OUT / f'{sys.argv[1]}.png').save(ico, sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
