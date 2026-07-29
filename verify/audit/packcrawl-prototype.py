"""팩 조립기 프로토타입 — 결정론 크롤.
규칙: 1홉(컬럼/필드 식별자 변형) → 검색 → 결과에서 식별자 추출 → 2홉 → 고정점.
선별: 정의(선언) 우선, 파일당 발췌 상한, 총 파일 상한.
"""
import json,re,sys
def _load(path):
    t=open(path).read()
    return json.loads(t[t.find('{'):t.rfind('}')+1])
CORPUS=_load('/home/claude/repos/semantic-layer-enrich-demo-v1/data/corpus-index-fineract.js')
ORM=_load('/home/claude/repos/semantic-layer-enrich-demo-v1/data/render-snapshot-data-v3-fineract.js')['results']

MAX_FILES=6; WINDOW=3; MAX_HOPS=3

def snake_to_camel(c):
    p=c.split('_'); return p[0]+''.join(x.title() for x in p[1:])

def seed_terms(cid):
    t,c=cid.split('.')
    out={c, snake_to_camel(c)}
    for suf in ('_enum','_id','_type_enum','_cv_id'):
        if c.endswith(suf):
            base=c[:-len(suf)]; out.add(base); out.add(snake_to_camel(base))
    # ORM 필드명 (peek_orm 등가 — 결정론 조회)
    for e in ORM[cid]['trace']:
        if e.get('op')=='peek_orm' and (e.get('result') or {}).get('present'):
            f=e['result'].get('field')
            if f: out.add(f)
    return {x for x in out if len(x)>=4}

def search(term):
    """grep 등가. 정의 선언 여부를 함께 판정."""
    hits=[]
    pat=re.compile(r'\b'+re.escape(term)+r'\b')
    for path,txt in CORPUS.items():
        if term not in txt: continue
        lines=txt.split('\n')
        idxs=[i for i,l in enumerate(lines) if pat.search(l)]
        if not idxs: continue
        is_def = bool(re.search(r'\b(enum|class|interface)\s+'+re.escape(term)+r'\b',txt)) or path.endswith('/'+term+'.java')
        hits.append({'file':path,'is_def':is_def,'n':len(idxs),'idxs':idxs,'lines':lines})
    hits.sort(key=lambda h:(not h['is_def'], -h['n']))
    return hits

def extract_identifiers(hits, term, limit=8):
    """검색 결과에서 다음 홉 후보 추출: 타입명(CamelCase), 파일명 유래 심볼."""
    out=set()
    for h in hits[:MAX_FILES]:
        for i in h['idxs'][:6]:
            for l in h['lines'][max(0,i-1):i+2]:
                for m in re.finditer(r'\b([A-Z][A-Za-z0-9]{5,})\b',l):
                    w=m.group(1)
                    if w!=term and not w.isupper(): out.add(w)
        stem=h['file'].split('/')[-1].replace('.java','')
        if stem!=term: out.add(stem)
    # 시드 term과의 어휘 겹침으로 관련도 필터 (예: PeriodFrequency 포함)
    core=re.findall(r'[A-Z][a-z]+|[a-z]+',term)
    core=[c.title() for c in core if len(c)>3]
    ranked=[]
    for w in out:
        score=sum(1 for c in core if c in w)
        if score>0: ranked.append((score,w))
    ranked.sort(reverse=True)
    return [w for _,w in ranked[:limit]]

def excerpt(h, term):
    out=[]
    if h['is_def']:
        # 정의 블록 전체(상한 40줄)
        txt='\n'.join(h['lines'])
        m=re.search(r'(public\s+)?enum\s+'+re.escape(term)+r'[\s\S]{0,1500}?;',txt)
        if m: return [('DEF', m.group()[:1500])]
    for i in h['idxs'][:2]:
        seg='\n'.join(h['lines'][max(0,i-WINDOW):i+WINDOW+1])
        out.append(('USE',seg[:400]))
    return out

def build_pack(cid):
    pack={'column':cid,'queries':[],'files':{},'defs':[],'absent':[]}
    frontier=list(seed_terms(cid)); searched=set()
    for hop in range(MAX_HOPS):
        nxt=[]
        for term in frontier:
            if term in searched: continue
            searched.add(term)
            hits=search(term)
            pack['queries'].append({'hop':hop+1,'term':term,'files':len(hits),'has_def':any(h['is_def'] for h in hits)})
            if not hits:
                pack['absent'].append(term); continue
            for h in hits[:MAX_FILES]:
                for kind,seg in excerpt(h,term):
                    key=h['file'].split('/')[-1]
                    if kind=='DEF':
                        pack['defs'].append({'symbol':term,'file':key,'text':seg})
                    else:
                        pack['files'].setdefault(key,[]).append(seg)
            nxt += extract_identifiers(hits,term)
        frontier=[t for t in dict.fromkeys(nxt) if t not in searched]
        if not frontier: break
    return pack

if __name__=='__main__':
    p=build_pack(sys.argv[1])
    print(json.dumps({'queries':p['queries'],'absent':p['absent'],
                      'defs':[{'symbol':d['symbol'],'file':d['file']} for d in p['defs']],
                      'use_files':list(p['files'])},ensure_ascii=False,indent=1))
    for d in p['defs']:
        print('\n--- DEF',d['symbol'],'@',d['file'])
        print(d['text'][:700])
