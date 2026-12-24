"""Reconcile two SchoolBilling PDF reports after pdftotext -layout. No plaintext logs."""
import argparse, collections, datetime, hashlib, json, re
from decimal import Decimal
from pathlib import Path
ROW=re.compile(r'^\s*\d+\s+\d+\s+(\d{4,10})\s+')
ROOM=re.compile(r'ม\.[1-6]/\d+')
REC=re.compile(r'\s(\d{4,6})\s+(\d{3,7})\s+(\d{1,2}/\d{1,2}/\d{4})\s+([\d,]+\.\d{2})\b')
DEBT=re.compile(r'(?<!\d)([\d,]+\.\d{2})\s*(?:\*.*)?$')
STATUSES={'ชชาระแลลว':'paid','ผผอนชชาระ':'partial','คลางชชาระ':'unpaid'}
def money(s):return int(Decimal(s.replace(',',''))*100)
def parse(text,debt=False):
    rooms=set();out=collections.defaultdict(list);room=None
    for l in text.splitlines():
        if 'ระดลบชลชน' in l or 'ระดนบชนช' in l:
            m=ROOM.search(l)
            if m:room=m.group();rooms.add(room)
        m=ROW.match(l)
        if not m:continue
        assert room
        if debt:
            amt=DEBT.search(l);assert amt
            out[m.group(1)].append({'room':room,'amount':money(amt.group(1)),'partial':'*ผ่อนชำระ' in l,'regular':'หหองเรรยนปกตพ' in l})
        else:
            status=next((v for k,v in STATUSES.items() if l.rstrip().endswith(k)),'unknown')
            embedded=re.search(r'\s(ม\.[1-6]/\d+)\s',l)
            rec=REC.search(l)
            out[m.group(1)].append({'room':room,'status':status,'embedded':embedded.group(1) if embedded else None,
                                   'receipt':(rec[1],rec[2],rec[3],money(rec[4])) if rec else None})
    return rooms,out
def resolve(a,d,full_unpaid):
    rooms={r['room'] for r in a};states={r['status'] for r in a}
    if len(rooms)!=1 or len(states)!=1:return None,'conflict'
    room=next(iter(rooms));status=next(iter(states))
    if status=='unknown' or any(r['embedded']!=room for r in a):return None,'unknown'
    if len(d)>1 or any(r['room']!=room for r in d):return None,'conflict'
    if status=='paid':return (0,'paid') if not d else (None,'conflict')
    if not d:return None,'missing_debt'
    amt=d[0]['amount']
    if status=='unpaid':return (amt,'unpaid') if amt>0 and len(a)==1 and not d[0]['partial'] else (None,'unpaid_zero')
    if status=='partial' and d[0]['partial']:
        if amt>0:return amt,'partial_due'
        receipts=[r['receipt'] for r in a]
        if not d[0]['regular'] or len(receipts)<2 or not all(receipts):return None,'partial_zero_unverified'
        if len({(v[0],v[1]) for v in receipts})!=len(receipts) or any(v[3]<=0 for v in receipts):return None,'partial_zero_unverified'
        total=sum(v[3] for v in receipts)
        reference=full_unpaid.get(room,[])
        # All verified standard-program full unpaid charges in the same room must agree.
        if len(reference)==1 and reference[0]==(total,) and total>0:return 0,'partial_paid_full'
        return None,'partial_zero_unverified'
    return None,'conflict'
def main():
    p=argparse.ArgumentParser();p.add_argument('--all',required=True);p.add_argument('--debt',required=True);p.add_argument('--all-pdf',required=True);p.add_argument('--debt-pdf',required=True);p.add_argument('--out',required=True);p.add_argument('--revised',required=True);args=p.parse_args()
    ar,a=parse(Path(args.all).read_text());dr,d=parse(Path(args.debt).read_text(),True)
    assert ar==dr and len(ar)==55 and len(a)==1558 and len(d)==1029 and d.keys()<=a.keys()
    assert all(len(x)==1 for x in d.values())
    assert sum(r[0]['amount'] for r in d.values())==417535000
    full_unpaid=collections.defaultdict(set)
    for k,v in d.items():
        if not v[0]['partial'] and v[0]['regular'] and v[0]['amount']>0 and all(x['status']=='unpaid' for x in a[k]):full_unpaid[v[0]['room']].add((v[0]['amount'],))
    rows=[];summary=collections.Counter();corrected=[]
    for sid,v in a.items():
        # Reference fee set converted to sorted list of one-element tuples for resolve.
        reference={key:sorted(vals) for key,vals in full_unpaid.items()}
        amount,reason=resolve(v,d.get(sid,[]),reference)
        summary[reason]+=1
        if amount is None:continue
        rows.append(dict(student_id=sid,class_room=v[0]['room'],academic_year=2569,semester=2,outstanding_cents=amount))
        if reason=='partial_paid_full':corrected.append({'student_id':sid,'class_room':v[0]['room'],'receipt_total_cents':sum(x['receipt'][3] for x in v)})
    assert len(rows)==1556 and len(corrected)==3 and all(x['receipt_total_cents']==320000 for x in corrected)
    assert sum(r['outstanding_cents'] for r in rows)==417535000
    checksum=hashlib.sha256(Path(args.all_pdf).read_bytes()+Path(args.debt_pdf).read_bytes()).hexdigest()
    b={'schema':'cnr-schoolbilling-current-preview-v1','current':{'revised_at':args.revised,'checksum':checksum,'rows':rows,'rooms':sorted(ar)},'unknown':len(a)-len(rows),'corrected':corrected}
    Path(args.out).write_text(json.dumps(b,ensure_ascii=False,separators=(',',':')))
    print('Reconciled',len(rows),'eligible,',len(corrected),'verified fully paid by multiple receipts, reasons',dict(summary),'total baht',sum(r['outstanding_cents'] for r in rows)/100)
if __name__=='__main__':main()
