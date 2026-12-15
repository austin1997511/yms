import sqlite3,json,pathlib,re
root=pathlib.Path(__file__).parent
SCHEMA=(root/'schema.sql').read_text()
SQL={k:v.replace("\\'","'") for k,v in re.findall(r"  (\w+):'((?:\\.|[^'\\])*)',", (root/'durable.mjs').read_text())}

db=sqlite3.connect(':memory:')
db.execute('PRAGMA foreign_keys=ON')
db.executescript(SCHEMA)
d='test-draft-id-000000000000'
body=lambda *assets:json.dumps({'mediaIds':list(assets)})
def do(key,*args):
 return db.execute(SQL[key],args)
def denied(fn,code):
 try: fn()
 except sqlite3.IntegrityError as e: assert code in str(e),str(e)
 else: raise AssertionError(code)
def put(draft,asset,mime='image/png',size=4,who='u1',now=1):
 return do('createAsset',draft,asset,mime,size,'hash-'+asset,now,who)
def release(draft,asset,rev):
 return do('release',draft,asset,draft,rev,draft,asset)
def replace(draft,old,new,rev,size=4):
 with db:
  do('releaseForReplacement',draft,old,draft,rev,draft,old,draft,new)
  do('replaceAsset',draft,new,'image/png',size,'hash-'+new,1,'u1',draft,rev,draft,old)
def create(draft,payload,who='u1',now=1):
 return do('insert',draft,payload,who,who,now,'op1','hash1')
denied(lambda:create(d,body('photo1')),'draft_media_unavailable')
put(d,'photo1')
do('chunk',d,'photo1',0,b'xxxx',d,'photo1','hash-photo1')
assert do('bytes',d,'photo1').fetchall()==[(b'xxxx',)]
denied(lambda:put(d,'big',size=12582912),'draft_media_budget')
create(d,body('photo1'))
assert release(d,'photo1',1).rowcount==0
denied(lambda:db.execute('DELETE FROM scheduler_draft_media WHERE draft_id=? AND id=?',(d,'photo1')),'draft_media_in_use')
put(d,'orphan')
db.commit()
replace(d,'photo1','would-replace-referenced',1)
assert do('asset',d,'photo1').fetchone() and not do('asset',d,'would-replace-referenced').fetchone()
replace(d,'orphan','would-override-stale-revision',0)
assert do('asset',d,'orphan').fetchone() and not do('asset',d,'would-override-stale-revision').fetchone()
put(d,'already-existing')
db.commit()
replace(d,'orphan','already-existing',1)
assert do('asset',d,'orphan').fetchone() and do('asset',d,'already-existing').fetchone()
denied(lambda:replace(d,'orphan','would-exceed-budget',1,12582912),'draft_media_budget')
assert do('asset',d,'orphan').fetchone()
do('chunk',d,'orphan',0,b'xxxx',d,'orphan','hash-orphan')
db.commit()
replace(d,'orphan','replacement',1)
assert not do('asset',d,'orphan').fetchone() and do('asset',d,'replacement').fetchone()
assert do('bytes',d,'orphan').fetchall()==[]
assert do('update',body('replacement'),'u2',2,'op2','hash2',d,1,'op2').rowcount==1
assert do('update',body('photo1'),'u3',3,'op3','hash3',d,1,'op3').rowcount==0
assert do('operation',d,'op1').fetchone()[1]==1 and do('operation',d,'op2').fetchone()[1]==2
assert release(d,'photo1',1).rowcount==0 and release(d,'photo1',2).rowcount==1
assert do('bytes',d,'photo1').fetchall()==[]
put(d,'recent',now=500)
do('trimOrphans',100)
assert do('asset',d,'replacement').fetchone() and do('asset',d,'recent').fetchone()
assert not do('asset',d,'already-existing').fetchone()
do('trimOperations',100)
assert not do('operation',d,'op1').fetchone() and do('operation',d,'op2').fetchone()
for i in range(39): create('d-'+str(i),body())
denied(lambda:create('overflow',body()),'draft_team_quota')
for i in range(40): create('q-'+str(i),body(),who='u2')
for i in range(20): create('r-'+str(i),body(),who='u3')
denied(lambda:create('team-overflow',body(),who='u3'),'draft_team_quota')
for i in range(5): put('u1-media-'+str(i),'full',size=12582912)
denied(lambda:put('u1-over','full',size=12582912),'draft_team_quota')
for i in range(5): put('u2-media-'+str(i),'full',size=12582912,who='u2')
for i in range(3): put('u3-media-'+str(i),'full',size=12582912,who='u3')
denied(lambda:put('u3-team-over','full',size=12582912,who='u3'),'draft_team_quota')
# The trigger aborts the whole CAS write on the 121st change by one account.
for i in range(120):
 assert do('update',body('replacement'),'rate-fixture',1000,'rate-'+str(i),'rate-hash',d,2+i,'rate-'+str(i)).rowcount==1
denied(lambda:do('update',body('replacement'),'rate-fixture',1000,'would-exceed-hour','never',d,122,'would-exceed-hour'),'draft_team_quota')
assert do('one',d).fetchone()[1]==122
assert do('operation',d,'would-exceed-hour').fetchone() is None
print('PASS D1-compatible SQLite schema: draft/account/team quotas, media/account/team quotas, CAS, stale and reference release guard, transactional replace rollback, cascading chunks, orphan+operation retention')
