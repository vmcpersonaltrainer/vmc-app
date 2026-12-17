"""Gera o index.html do app próprio a partir do app do Claude (mesmo código).
Uso: python3 build.py caminho/do/app-do-claude.html"""
import sys, time
src = open(sys.argv[1] if len(sys.argv) > 1 else 'app-source.html', encoding='utf-8').read()
head = ('<link rel="manifest" href="manifest.webmanifest">\n'
        '<link rel="apple-touch-icon" href="apple-touch-icon.png">\n'
        '<link rel="icon" href="icon-192.png">\n'
        '<meta name="theme-color" content="#22262a">\n'
        '<meta name="apple-mobile-web-app-capable" content="yes">\n'
        '<meta name="mobile-web-app-capable" content="yes">\n'
        '<meta name="apple-mobile-web-app-title" content="VMC App">\n'
        '<meta name="apple-mobile-web-app-status-bar-style" content="default">\n'
        '<script>window.VMC_BUILD="' + str(int(time.time())) + '";</script>\n'
        '<script src="vendor/supabase.js"></script>\n<script src="supa.js?v=' + str(int(time.time())) + '"></script>\n')
assert src.count('</head>') == 1
out = src.replace('</head>', head + '</head>')
open('index.html', 'w', encoding='utf-8').write(out)
print('index.html ok', len(out))
