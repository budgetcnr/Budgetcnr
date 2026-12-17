"""Validate the two authorized workbooks; emit no student information to logs."""
import argparse, hashlib, io, json, re, runpy
from datetime import datetime
from pathlib import Path
import openpyxl

HERE = Path(__file__).resolve().parent
base = runpy.run_path(str(HERE / 'read-tuition-sheet.py'))
money = base['cents']
CURRENT_TERMS = (2569, 2)
ROOM = re.compile(r'ระดับชั้น\s*(ม\.([1-6])\s*/\s*(\d{1,2}))')
ID = re.compile(r'\d{4,10}')

def canonical(b):
    return json.dumps(b, sort_keys=True, ensure_ascii=False, separators=(',', ':'))

def parse_current(data):
    w = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    if set(w.sheetnames) != {f'ม.{i}' for i in range(1, 7)}:
        raise ValueError('Current workbook worksheet coverage changed')
    seen, rooms, out = set(), set(), []
    for s in w:
        rows = iter(s.values)
        headers = [next(rows) for _ in range(4)]
        if str(headers[3][1] or '').strip() != 'เลขประจำตัว' or str(headers[3][3] or '').strip() != '2/2569' or 'ภาคเรียนที่ 2 ปีการศึกษา 2569' not in str(headers[2][0]):
            raise ValueError('Current workbook term or column mismatch')
        room = None
        covered = False
        for row in rows:
            a,b,c,d = (list(row) + [None]*4)[:4]
            if room_header := ROOM.fullmatch(str(a or '').strip()):
                room = f'ม.{room_header[2]}/{int(room_header[3])}'
                if not room.startswith(s.title+'/') or room in rooms:
                    raise ValueError('Invalid classroom header')
                rooms.add(room)
                covered = True
                continue
            sid = str(int(b)) if isinstance(b,(int,float)) and float(b).is_integer() else str(b or '').strip()
            if not b or not ID.fullmatch(sid):
                if isinstance(a,(int,float)) and c:
                    raise ValueError('Missing student ID in current workbook')
                continue
            if sid in seen or not room or not c or d is None or not str(d).strip() or str(d).strip()=='-':
                raise ValueError('Invalid, duplicate or blank current record')
            seen.add(sid)
            out.append({'student_id':sid,'class_room':room,'academic_year':2569,
                        'semester':2,'outstanding_cents':money(d)})
        if not covered:
            raise ValueError('Current workbook grade has no classroom coverage')
    if not out:
        raise ValueError('Current workbook has no rows')
    return sorted(rooms), out

def parse_both(current, historical, c_date, h_date):
    dt = [datetime.fromisoformat(x.replace('Z','+00:00')) for x in (c_date,h_date)]
    if any(x.utcoffset() is None for x in dt):
        raise ValueError('Source revision time must include offset')
    cr, cs = parse_current(current)
    history = base['parse_workbook'](historical)
    scopes = [tuple(t) for c in history['coverage'] for t in c['terms']]
    if any(t>=CURRENT_TERMS for t in scopes):
        raise ValueError('Historical and current workbook scope overlaps')
    if any(not r['details_available'] for r in history['records']):
        raise ValueError('Historical record does not reconcile')
    hs = [{'student_id': r['student_id'], 'class_room': r['class_room'], **e}
          for r in history['records'] for e in r['entries']]
    h_rooms=sorted(c['class_room'] for c in history['coverage'])
    result={'schema':'cnr-tuition-weekly-v1',
            'current':{'revised_at':c_date,'checksum':hashlib.sha256(current).hexdigest(),
                       'rooms':cr,'rows':cs},
            'arrears':{'revised_at':h_date,'checksum':hashlib.sha256(historical).hexdigest(),
                       'as_of':history['as_of'],'rooms':h_rooms,'rows':hs,
                       'pending_roster_rows':history['pending_roster_rows']}}
    return result

if __name__ == '__main__':
    ap=argparse.ArgumentParser()
    for n in ('current','historical','current-revised','historical-revised','output'):
        ap.add_argument('--'+n,required=True)
    a=ap.parse_args()
    try:
        b=parse_both(Path(a.current).read_bytes(),Path(a.historical).read_bytes(),a.current_revised,a.historical_revised)
        with open(a.output,'x',encoding='utf-8') as f:
            f.write(canonical(b))
        Path(a.output).chmod(0o600)
        print('Validated both source workbooks, with no overlapping terms.')
    except Exception:
        raise SystemExit('Weekly source validation failed. No personal data logged.')
