import json,sys,glob,os
R='~/.claude/jobs/c76d6d80/tmp/reach/eval/'
def rows(path, eng, suite):
    d=json.load(open(path))
    return d['engines'][eng]['results'][suite]['rows']
def stats(rs):
    top1=sum(1 for x in rs if x['rank']==1); top3=sum(1 for x in rs if x['rank'] is not None and x['rank']<=3)
    mrr=sum((1/x['rank']) if x['rank'] else 0 for x in rs)/len(rs)
    return top1,top3,mrr
floors=sys.argv[1].split(',')
for eng in ['v1','v2']:
  for suite,fname in [('self-match','self'),('mimic','holdout')]:
    for f in floors:
        p=R+f'{fname}-{f}.json'
        if not os.path.exists(p): continue
        rs=rows(p,eng,suite) if suite=='mimic' else rows(p,eng,'self-match')
        t1,t3,m=stats(rs)
        ranks=[x['rank'] for x in rs]
        print(f'{fname:9s} {eng} floor={f:<4s} n={len(rs)} top1={t1} top3={t3} MRR={m:.4f} ranks={ranks}')
