# -*- coding: utf-8 -*-
"""Builds the Sinhala user guide PDF from content.py and images/.

Usage: python docs/user-guide/build.py     (needs Google Chrome and pypdf; uses the Windows font Nirmala UI)
"""
import html
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from io import BytesIO
from pathlib import Path

from pypdf import PdfReader

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))
from content import C  # noqa: E402

OUT = HERE / 'Rainbow-Distributors-User-Guide-Sinhala.pdf'
CHROME = os.environ.get('CHROME', r'C:\Program Files\Google\Chrome\Application\chrome.exe')
EDITION = '2026 දෙසැම්බර්'

CSS = '''
@page { size: A4; margin: 17mm 17mm 19mm; @bottom-center { content: counter(page); font: 9pt "Nirmala UI"; color: #555 } @bottom-left { content: "Rainbow Distributors"; font: 8.5pt "Nirmala UI"; color: #888 } }
@page :first { margin: 0; @bottom-center { content: none } @bottom-left { content: none } }
* { box-sizing: border-box }
body { margin: 0; font: 10.6pt/1.62 "Nirmala UI", sans-serif; color: #1b1b1b; -webkit-print-color-adjust: exact }
a { color: inherit; text-decoration: none }
.cover { height: 297mm; background: #000; color: #fff; text-align: center; padding: 34mm 20mm 0; break-after: page; position: relative }
.cover img { width: 108mm } .cover h1 { font-size: 30pt; line-height: 1.35; margin: 12mm 0 2mm } .cover p { font-size: 14pt; margin: 0; color: #ddd }
.cover .bar { width: 30mm; height: 1.4mm; background: #e11d1d; margin: 8mm auto }
.cover .foot { position: absolute; left: 0; right: 0; bottom: 18mm; font-size: 10.5pt; color: #aaa }
.toc h1, .ch h1 { font-size: 21pt; line-height: 1.35; margin: 0 }
.toc { break-after: page } .toc h1 { margin-bottom: 5mm; border-bottom: .8mm solid #e11d1d; padding-bottom: 2mm }
.toc a { display: flex; align-items: baseline; gap: 2mm } .toc a i { flex: 1; border-bottom: .3mm dotted #aaa }
.toc .c { font-weight: bold; margin-top: 2.3mm; break-after: avoid } .toc .s { padding-left: 9mm; font-size: 9.6pt; line-height: 1.5; color: #333 }
.toc .n { width: 9mm; color: #c01414 } .toc .entry { break-inside: avoid }
.ch { break-before: page; border-bottom: .8mm solid #e11d1d; padding-bottom: 3mm; margin-bottom: 5mm }
.ch .no { color: #c01414; font-weight: bold; font-size: 11pt } .ch p { margin: 1mm 0 0; color: #444 }
h2 { font-size: 14pt; line-height: 1.4; margin: 7mm 0 2mm; break-after: avoid }
p { margin: 2mm 0; orphans: 2; widows: 2 }
.u { font: 600 .92em "Segoe UI", "Nirmala UI", sans-serif; background: #f0f1f4; border: .25mm solid #c9ccd3; border-radius: 1.2mm; padding: 0 1.3mm; box-decoration-break: clone; -webkit-box-decoration-break: clone }
figure { margin: 3mm auto; break-inside: avoid; text-align: center } figure img { width: 100%; border: .25mm solid #cfd2d8; border-radius: 1.5mm; display: block }
figcaption { font-size: 9pt; color: #555; margin-top: 1.2mm; line-height: 1.5 }
ol, ul { margin: 2mm 0 3mm; padding: 0; list-style: none } li { position: relative; padding-left: 8.5mm; margin: 1.5mm 0; break-inside: avoid }
li > b.k { position: absolute; left: 0; top: .5mm; width: 5.6mm; height: 5.6mm; border-radius: 50%; font: bold 8.5pt/5.6mm Arial; text-align: center; color: #fff; background: #2b2f36 }
.marks li > b.k { background: #e11d1d } ul li::before { content: ""; position: absolute; left: 2.4mm; top: 3mm; width: 1.6mm; height: 1.6mm; border-radius: 50%; background: #e11d1d }
.marks.wide { columns: 2; column-gap: 8mm; break-inside: avoid } .marks.wide li { min-height: 6.6mm; margin: 0; padding-bottom: 1.6mm }
.side { display: flex; gap: 6mm; align-items: flex-start; break-inside: avoid; margin: 3mm 0 } .side figure { margin: 0; flex: none } .side ol { flex: 1; margin-top: 0 }
.figs { display: flex; justify-content: space-between; align-items: flex-start; break-inside: avoid; margin: 3mm 0 } .figs figure { margin: 0 }
.tip, .warn { break-inside: avoid; border-left: 1.4mm solid; border-radius: 1mm; padding: 2mm 4mm; margin: 4mm 0 } .tip { background: #eef6ff; border-color: #2563eb } .warn { background: #fff1f1; border-color: #e11d1d }
.tip::before, .warn::before { font-weight: bold; display: block } .tip::before { content: "මතක තබා ගන්න"; color: #1d4fbf } .warn::before { content: "අවධානයට"; color: #b91515 }
table { width: 100%; border-collapse: collapse; margin: 3mm 0 4mm; font-size: 9.9pt } th { text-align: left; background: #1b1b1b; color: #fff; padding: 1.4mm 2.5mm } td { padding: 1.5mm 2.5mm; border-bottom: .25mm solid #d9dbe0; vertical-align: top } th .u { color: #1b1b1b } tr, table.short { break-inside: avoid } thead { display: table-header-group }
.check li { padding: 1.6mm 0 1.6mm 9mm; margin: 0; border-bottom: .25mm solid #e1e3e8 } .check li::before { width: 4mm; height: 4mm; left: 1mm; top: 3.2mm; border-radius: .6mm; background: none; border: .4mm solid #444 }
.qa { break-inside: avoid; margin: 0 0 3.5mm } .qa b { display: block }
.gloss { columns: 2; column-gap: 9mm } .gloss div { display: flex; gap: 3mm; border-bottom: .25mm solid #e1e3e8; padding: 1mm 0; break-inside: avoid } .gloss span { width: 44% ; font-weight: 600 } .gloss em { font-style: normal; flex: 1 }
'''


def conjuncts(t):
    """Join Sinhala yansaya/rakaransaya (needs a zero-width joiner after the hal sign)"""
    return re.sub('([ක-රල-ෆ]\u0dca)(?=[යර])', lambda m: m[1] if m[1][0] == 'ර' else m[1] + '\u200d', t)


def tx(t):
    t = html.escape(conjuncts(t), quote=False)
    t = re.sub(r'\[\[(.+?)\]\]', r'<span class="u">\1</span>', t)
    return re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', t)


def figure(name, cap, w):
    return f'<figure style="width:{w}%"><img src="images/{name}.jpg" alt=""><figcaption>{tx(cap)}</figcaption></figure>'


def numbered(items, cls):
    return f'<ol class="{cls}">' + ''.join(f'<li><b class="k">{i}</b>{tx(s)}</li>' for i, s in enumerate(items, 1)) + '</ol>'


def page(numbers):
    body, toc, n = [], [], 0
    link = lambda id, cls, label, t: f'<div class="entry"><a class="{cls}" href="#{id}">{label}<span>{tx(t)}</span><i></i><span>{numbers.get(id, "")}</span></a></div>'
    for kind, *a in C:
        if kind == 'ch':
            n += 1
            toc.append(link(a[0], 'c', f'<span class="n">{n}</span>', a[1]))
            body.append(f'<div class="ch" id="{a[0]}"><div class="no">{n} වන පරිච්ඡේදය</div><h1>{tx(a[1])}</h1><p>{tx(a[2])}</p></div>')
        elif kind == 'h':
            toc.append(link(a[0], 's', '', a[1]))
            body.append(f'<h2 id="{a[0]}">{tx(a[1])}</h2>')
        elif kind == 'p':
            body.append(f'<p>{tx(a[0])}</p>')
        elif kind in ('steps', 'marks'):
            body.append(numbered(a[0], kind + (' wide' if len(a[0]) > 3 and max(map(len, a[0])) < 95 else '')))
        elif kind in ('ul', 'check'):
            body.append(f'<ul class="{kind}">' + ''.join(f'<li>{tx(s)}</li>' for s in a[0]) + '</ul>')
        elif kind == 'fig':
            body.append(figure(*a))
        elif kind == 'side':
            name, cap, w, cls, items = a
            body.append(f'<div class="side">{numbered(items, cls)}{figure(name, cap, w)}</div>')
        elif kind == 'figs':
            body.append('<div class="figs">' + ''.join(figure(*f) for f in a[0]) + '</div>')
        elif kind in ('tip', 'warn'):
            body.append(f'<div class="{kind}">{tx(a[0])}</div>')
        elif kind == 'table':
            head, rows, widths = a
            cols = ''.join(f'<col style="width:{w}%">' for w in widths) if widths else ''
            body.append(f'<table class="{"short" if len(rows) < 7 else ""}"><colgroup>{cols}</colgroup><thead><tr>' + ''.join(f'<th>{tx(x)}</th>' for x in head) + '</tr></thead><tbody>'
                        + ''.join('<tr>' + ''.join(f'<td>{tx(x)}</td>' for x in r) + '</tr>' for r in rows) + '</tbody></table>')
        elif kind == 'qa':
            body.extend(f'<div class="qa"><b>{tx(q)}</b>{tx(ans)}</div>' for q, ans in a[0])
        elif kind == 'gloss':
            body.append('<div class="gloss">' + ''.join(f'<div><span>{html.escape(e)}</span><em>{tx(s)}</em></div>' for e, s in a[0]) + '</div>')
        else:
            raise ValueError(kind)
    cover = (f'<div class="cover"><img src="images/seal.jpg" alt="Rainbow Distributors"><h1>{tx("පරිශීලක අත්පොත")}</h1><p>{tx("විකුණුම් සහ තොග කළමනාකරණ පද්ධතිය")}</p>'
             f'<div class="bar"></div><p>Rainbow Distributors</p><div class="foot">{tx(EDITION)}</div></div>')
    css = conjuncts(CSS)
    return (f'<!doctype html><html lang="si"><meta charset="utf-8"><title>Rainbow Distributors - {conjuncts("පරිශීලක අත්පොත")}</title><style>{css}</style>'
            f'<body>{cover}<div class="toc"><h1>{tx("පටුන")}</h1>{"".join(toc)}</div>{"".join(body)}</body></html>')


def render(numbers):
    """The PDF as bytes. Chrome can hang at start-up, and take minutes to close after the PDF is written, so nothing here waits for it to close."""
    src = HERE / '.guide.html'
    src.write_text(page(numbers), encoding='utf-8')
    try:
        for _ in (1, 2):
            work = Path(tempfile.mkdtemp(prefix='guide-'))
            pdf = work / 'guide.pdf'
            chrome = subprocess.Popen([CHROME, '--headless', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking',
                                       '--disable-component-update', '--disable-sync', '--disable-breakpad', f'--user-data-dir={work / "profile"}',
                                       '--no-pdf-header-footer', '--generate-pdf-document-outline', f'--print-to-pdf={pdf}', src.as_uri()],
                                      stderr=subprocess.DEVNULL)
            data = b''
            end = time.monotonic() + 50
            while time.monotonic() < end and not data.rstrip().endswith(b'%%EOF'):
                time.sleep(0.5)
                try:
                    data = pdf.read_bytes()
                except OSError:
                    pass
            subprocess.Popen(['taskkill', '/PID', str(chrome.pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # with its child processes
            shutil.rmtree(work, ignore_errors=True)
            if data.rstrip().endswith(b'%%EOF'):
                return data
        sys.exit('Chrome did not write the PDF')
    finally:
        src.unlink()


def page_numbers(data):
    """Page of every chapter and section, from the links the table of contents got in the PDF"""
    pdf = PdfReader(BytesIO(data))
    return {name.lstrip('/'): pdf.get_destination_page_number(d) + 1 for name, d in pdf.named_destinations.items()}


if __name__ == '__main__':
    first = page_numbers(render({}))
    book = render(first)
    final = page_numbers(book)
    ids = [a[0] for k, *a in C if k in ('ch', 'h')]
    missing = [i for i in ids if i not in final]
    if missing or first != final:
        sys.exit(f'Table of contents is not right: missing {missing}, moved {[i for i in ids if first.get(i) != final.get(i)]}')
    OUT.write_bytes(book)  # only when the page numbers are right
    print(f'{OUT.name}: {len(PdfReader(OUT).pages)} pages, {OUT.stat().st_size / 1e6:.1f} MB')
