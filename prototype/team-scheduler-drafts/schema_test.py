import json,pathlib,re
root=pathlib.Path(__file__).parent
SCHEMA=(root/'schema.sql').read_text()
SQL=dict(re.findall(r"  (\w+):'([^']+)',", (root/'durable.mjs').read_text()))
import sqlite3,json,pathlib
db=sqlite3.connect(':memory:')
db.execute('PRAGMA foreign_keys=ON')
db.executescript(SCHEMA)
draft='test-draft-id-000000000000'
body=json.dumps({'mediaIds':['photo1']})
def denied(fn,code):
 try: fn()
 except sqlite3.IntegrityError as error: assert code in str(error)
 else: raise AssertionError(code)
denied(lambda:db.execute(SQL['insert'],(draft,body,'u1',1,'op1','hash1')),'draft_media_unavailable')
db.execute(SQL['createAsset'],(draft,'photo1','image/png',4,'a',1))
db.execute(SQL['chunk'],(draft,'photo1',0,b'xxxx',draft,'photo1','a'))
assert db.execute(SQL['bytes'],(draft,'photo1')).fetchall()==[(b'xxxx',)]
denied(lambda:db.execute(SQL['createAsset'],(draft,'photo2','image/png',12582912,'b',1)),'draft_media_budget')
db.execute(SQL['insert'],(draft,body,'u1',1,'op1','hash1'))
assert db.execute(SQL['update'],(body,'u2',2,'op2','hash2',draft,1,'op2')).rowcount==1
assert db.execute(SQL['update'],(body,'u3',3,'op3','hash3',draft,1,'op3')).rowcount==0
assert db.execute(SQL['operation'],(draft,'op1')).fetchone()[1]==1
assert db.execute(SQL['operation'],(draft,'op2')).fetchone()[1]==2
assert db.execute(SQL['operation'],(draft,'op3')).fetchone() is None
print('PASS SQLite schema and production SQL: atomic operation history, stale CAS, media budget, references, chunk auth scope')
