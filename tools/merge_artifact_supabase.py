#!/usr/bin/env python3
"""VMC · mescla artifact (Claude) <-> Supabase sem apagar nada.

Uso: python3 merge.py <pasta_artifact> <arquivo_supabase.txt> <pasta_saida>

pasta_artifact: arquivos .jsonl de db_list (as_file) do artifact:
  logs.jsonl, notes.jsonl, forms.jsonl, students.jsonl, portal.jsonl,
  plogs__<uid>.jsonl  (= portal/<uid>/logs)
arquivo_supabase: resultado salvo de
  select coll,id,updated_at,data from docs where coll in ('logs','notes','forms','students','portal')

Regras
- logs, notes, forms: o que só existe no artifact (ou está mais novo lá) vai para o app (Supabase).
  O que só existe no app fica só no relatório (o app é o destino final da migração).
  Se existe nos dois e é diferente, vence o treino concluído (done); empatado, vence o
  updatedAt mais novo. Nunca apaga.
- logs do aluno no artifact (portal/<uid>/logs/x) equivalem a logs/x no Supabase.
- students e portal: só copia para o Supabase o que não existe lá (o app é a fonte principal
  do cadastro e dos programas). Nada é sobrescrito.
Saída: supa_N.sql (upserts) e report.json
"""
import json, os, sys, glob, re

TRAINER = '8c95ee53-d3e7-49cf-bee0-04d699d5a271'
art_dir, supa_file, out = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(out, exist_ok=True)
for f in glob.glob(os.path.join(out, '*')): os.remove(f)


def rd(f):
    res = []
    if not os.path.exists(f): return res
    for ln in open(f, encoding='utf-8'):
        ln = ln.strip()
        i = ln.find('{')
        if i < 0: continue
        try: o = json.loads(ln[i:])
        except Exception: continue
        if 'id' in o and 'data' in o: res.append(o)
    return res


def rd_supa(f):
    t = json.load(open(f, encoding='utf-8'))
    t = t['result'] if isinstance(t, dict) else t
    i, j = t.find('['), t.rfind(']')
    return json.loads(t[i:j + 1])


def canon(d):
    return json.dumps(d, sort_keys=True, ensure_ascii=False)


def ts(d, fallback=''):
    return str((d or {}).get('updatedAt') or (d or {}).get('doneAt') or (d or {}).get('createdAt') or fallback or '')


def better(a, b):
    """True se a deve vencer b (a e b = data)."""
    da, db = bool(a.get('done')), bool(b.get('done'))
    if da != db: return da
    return ts(a) > ts(b)


supa = {}
for r in rd_supa(supa_file):
    supa[(r['coll'], r['id'])] = r

art = {}       # (coll,id) -> {'data','version','path'}  (melhor cópia do artifact)
art_coach = {} # (coll,id) -> version do doc no caminho do treinador (logs/x, notes/x...)
for coll in ('logs', 'notes', 'forms', 'students'):
    for o in rd(os.path.join(art_dir, coll + '.jsonl')):
        art[(coll, o['id'])] = {'data': o['data'], 'version': o.get('version'), 'path': coll + '/' + o['id']}
        art_coach[(coll, o['id'])] = o.get('version')
for f in glob.glob(os.path.join(art_dir, 'plogs__*.jsonl')):
    uid = os.path.basename(f)[len('plogs__'):-len('.jsonl')]
    for o in rd(f):
        k = ('logs', o['id']); cur = art.get(k)
        if not cur or better(o['data'], cur['data']):
            art[k] = {'data': o['data'], 'version': o.get('version'), 'path': 'portal/' + uid + '/logs/' + o['id']}

to_supa, to_art, rep = [], [], {'to_supabase': [], 'to_artifact': [], 'conflicts_kept': []}
for k in sorted(set(art) | set(supa)):
    coll, id_ = k
    a, s = art.get(k), supa.get(k)
    sd = s['data'] if s else None
    ad = a['data'] if a else None
    if coll in ('students', 'portal'):
        if a and not s:
            to_supa.append((coll, id_, ad)); rep['to_supabase'].append(coll + '/' + id_)
        continue
    if a and not s:
        to_supa.append((coll, id_, ad)); rep['to_supabase'].append(coll + '/' + id_); continue
    if s and not a:
        to_art.append((coll, id_, sd, None)); rep['to_artifact'].append(coll + '/' + id_); continue
    if canon(ad) == canon(sd): continue
    if better(ad, sd):
        to_supa.append((coll, id_, ad)); rep['to_supabase'].append(coll + '/' + id_ + ' (mais novo no artifact)')
    elif better(sd, ad):
        to_art.append((coll, id_, sd, art_coach.get(k))); rep['to_artifact'].append(coll + '/' + id_ + ' (mais novo no app)')
    else:
        rep['conflicts_kept'].append(coll + '/' + id_)


def q(s):
    return "'" + s.replace("'", "''") + "'"


chunk, size, n = [], 0, 0
def flush():
    global chunk, size, n
    if not chunk: return
    n += 1
    open(os.path.join(out, 'supa_%d.sql' % n), 'w', encoding='utf-8').write('\n'.join(chunk) + '\n')
    chunk, size = [], 0
for coll, id_, d in to_supa:
    cond = "where (public.docs.data->>'updatedAt') is null or (public.docs.data->>'updatedAt') < (excluded.data->>'updatedAt') or ((excluded.data->>'done') = 'true' and coalesce(public.docs.data->>'done','false') <> 'true')"
    if coll in ('students', 'portal'):
        stmt = "insert into public.docs(trainer_id,coll,id,data) values (%s,%s,%s,%s::jsonb) on conflict (trainer_id,coll,id) do nothing;" % (q(TRAINER), q(coll), q(id_), q(json.dumps(d, ensure_ascii=False)))
    else:
        stmt = "insert into public.docs(trainer_id,coll,id,data) values (%s,%s,%s,%s::jsonb) on conflict (trainer_id,coll,id) do update set data=excluded.data %s;" % (q(TRAINER), q(coll), q(id_), q(json.dumps(d, ensure_ascii=False)), cond)
    chunk.append(stmt); size += len(stmt)
    if size > 250000: flush()
flush()

m = 0  # sentido artifact <- app fica só no relatório: o app é o destino final
rep['counts'] = {'to_supabase': len(to_supa), 'to_artifact': len(to_art), 'supa_files': n, 'art_files': m}
json.dump(rep, open(os.path.join(out, 'report.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(json.dumps(rep['counts']))
for x in rep['to_supabase'][:60]: print('-> app     ', x)
for x in rep['to_artifact'][:60]: print('-> artifact', x)
