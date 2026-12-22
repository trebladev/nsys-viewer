import os,sys,sqlite3,json,subprocess,shutil,glob,tempfile,re,fcntl,time
from pathlib import Path
def convert(x):
    if isinstance(x,bytes):return None
    if isinstance(x,int) and abs(x)>9007199254740991:return str(x)
    return x
def mark(p):
    s=p.stat()
    return (s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def version(p):
    try:
        s=subprocess.check_output([p,'--version'],timeout=8,stderr=subprocess.DEVNULL).decode()
        return tuple(map(int,re.search(r'\d+\.\d+\.\d+',s).group().split('.')))
    except Exception:return (0,)

import queue,threading,base64,zlib,hashlib
os.umask(0o077)
root=Path.home()/'.cache'/'orca-nsys'/'v1'
root.mkdir(parents=True,exist_ok=True,mode=0o700)
output=threading.Lock()
def send(sid,**data):
    raw=json.dumps(dict(data,sid=sid),separators=(',',':'),ensure_ascii=True,allow_nan=False)
    if len(raw)>900:
        packed=base64.b64encode(zlib.compress(raw.encode(),2)).decode()
        if len(packed)<len(raw):raw='Z'+packed
    with output: print("NSYS1:"+raw,flush=True)

# Per-database locks cover the complete reader lifetime. The directory gate
# serializes admission and pruning across SSH processes, never an export.
def manage(action='status',limit=None,reserve=0,keep=None):
    with open(root/'.quota.lock','a') as gate:
        fcntl.flock(gate,fcntl.LOCK_EX)
        config=root/'.limit'
        if action=='limit':
            if type(limit)!=int or not 1<=limit<=1024:raise ValueError('上限需为 1–1024 GiB')
            tmp=root/'.limit.tmp'
            tmp.write_text(str(limit))
            tmp.replace(config)
        cap=(int(config.read_text()) if config.exists() else 4)*2**30
        if reserve>cap:raise ValueError('导出文件超过缓存上限，请调整 SSH 缓存设置')
        entries=[]
        for db in root.glob('*.sqlite'):
            if not re.fullmatch('[0-9a-f]{64}',db.stem) or db.is_symlink() or not db.is_file():continue
            stat=db.stat()
            entries.append((stat.st_mtime_ns,db,stat.st_size))
        used=sum(x[2] for x in entries)
        freed=active=removed=0
        for _,db,size in sorted(entries):
            with open(db.with_suffix('.lock'),'a') as lock:
                try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:
                    active+=1
                    continue
                if (action=='clear' or (action!='status' and used+reserve>cap)):
                    db.unlink()
                    freed+=size
                    used-=size
                    removed+=1
        if reserve and used+reserve>cap:raise ValueError('使用中的数据库占满缓存，请关闭其他报告或调高上限')
        if keep:keep[0].replace(keep[1])
        return dict(used=used,limit=cap,freed=freed,active=active,count=len(entries)-removed)

def identify(data):
    p=Path(data['file'])
    if not p.is_absolute() or not p.is_file() or p.suffix.lower()!='.nsys-rep':raise ValueError('远端文件不可用')
    before=mark(p)
    meta=subprocess.check_output(['stat','-Lc','%s|%i|%y|%z|%d','--',str(p)],env=dict(os.environ,LC_ALL='C'),timeout=10).decode().strip()
    key=hashlib.sha256(('ssh-v1\0'+data['uri']+'\0'+meta).encode()).hexdigest()
    if (data.get('key') and key!=data['key']) or not before[1] or mark(p)!=before:raise ValueError('报告已变化，请重新加载')
    return p,before,key

# Include viewer indexes in the size checked before atomic publication.
def index_export(out,stop):
    con=sqlite3.connect(str(out))
    try:
        con.execute('pragma trusted_schema=off')
        con.set_progress_handler(lambda:int(stop.is_set()),10000)
        tables={r[0] for r in con.execute("select name from sqlite_master where type='table'")}
        for suffix in ('KERNEL','RUNTIME','MEMCPY','MEMSET','NVTX_EVENTS'):
            table=suffix if suffix=='NVTX_EVENTS' else 'CUPTI_ACTIVITY_KIND_'+suffix
            if table not in tables:continue
            con.execute('create index if not exists viewer_'+suffix+' on '+table+'(start,end)')
            if suffix in ('KERNEL','RUNTIME'):con.execute('create index if not exists corr_'+suffix+' on '+table+'(correlationId)')
            if suffix=='NVTX_EVENTS':con.execute('create index if not exists long_nv on NVTX_EVENTS(start,end) where end-start>1000000')
        con.commit()
    finally:con.close()

def read_lock(lock,stop):
    while not stop.is_set():
        try:
            fcntl.flock(lock,fcntl.LOCK_SH|fcntl.LOCK_NB)
            return
        except BlockingIOError:stop.wait(.1)
    raise ValueError('已取消')

def setup(p,before,key,lock,sid,stop):
    db=root/(key+'.sqlite')
    read_lock(lock,stop)
    hit=db.exists()
    if not hit:
        fcntl.flock(lock,fcntl.LOCK_UN)
        while True:
            if stop.is_set():raise ValueError('已取消')
            try:
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if db.exists():
                    read_lock(lock,stop)
                    if db.exists():break
                    fcntl.flock(lock,fcntl.LOCK_UN)
                stop.wait(.1)
        hit=db.exists()
        if not hit:
            bins=[shutil.which('nsys')]+glob.glob('/usr/local/cuda*/bin/nsys')+glob.glob('/opt/nvidia/nsight-systems*/bin/nsys')
            bins=set(os.path.realpath(b) for b in bins if b and os.access(b,os.X_OK))
            if not bins:raise ValueError('远端没有找到 nsys')
            if shutil.disk_usage(root).free < max(2**30, before[1]*6)+2**30:raise ValueError('远端导出缓存空间不足')
            exe=max(bins,key=version)
            send(sid,state='远端 nsys 导出 SQLite · '+'.'.join(map(str,version(exe))))
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                out=Path(tmp)/'trace.sqlite'
                process=subprocess.Popen([exe,'export','-t','sqlite','-o',str(out),str(p)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL)
                try:
                    start=time.monotonic()
                    while process.poll() is None:
                        if time.monotonic()-start>1200:raise ValueError('远端导出超时')
                        if stop.wait(.4):raise ValueError('远端导出取消')
                    if process.returncode or not out.is_file():raise ValueError('远端导出失败，请检查 nsys 版本或报告完整性')
                    if mark(p)!=before:raise ValueError('导出期间文件已变化，请重试')
                    index_export(out,stop)
                    if stop.is_set() or mark(p)!=before:raise ValueError('已取消或文件已变化')
                    manage('trim',reserve=out.stat().st_size,keep=(out,db))
                finally:
                    if process.poll() is None:process.terminate();process.wait()
    con=sqlite3.connect(str(db),timeout=60)
    con.row_factory=sqlite3.Row
    con.execute('PRAGMA trusted_schema=OFF')
    con.execute('PRAGMA cache_size=-32768')
    # Serialize the non-atomic lock downgrade with cleanup.
    if not hit:
        with open(root/'.quota.lock','a') as gate:
            fcntl.flock(gate,fcntl.LOCK_EX)
            read_lock(lock,stop)
    os.utime(db,None)
    return con,hit

def execute(con,sql,quantiles=False):
    index=sql.lower().startswith('create index if not exists ')
    if not index and not re.match(r'^\s*(select\b|with\b|pragma table_info\()',sql,re.I):raise ValueError('未知查询')
    con.execute('pragma query_only='+('OFF' if index else 'ON'))
    rows=[]
    for row in con.execute(sql):
        values={k:convert(row[k]) for k in row.keys()}
        if quantiles:
            # Same nearest-rank percentiles as the SQLite window query.
            samples=sorted(map(int,values.pop('__durations').split(',')))
            for pct in (50,90,99):values['p'+str(pct)]=samples[(pct*len(samples)-1)//100]
        rows.append(values)
        if len(rows)>40000:raise ValueError('结果过大，请缩小范围')
    if index:con.commit()
    return rows

def serve(sid,data,inbox,stop,tasks):
    con=None
    try:
        if 'cache' in data:
            send(sid,ready=True,cache=manage(data['cache'],data.get('limit')))
            return
        p,before,key=identify(data)
        with open(root/(key+'.lock'),'a') as lock:
            con,hit=setup(p,before,key,lock,sid,stop)
            try:
                con.set_progress_handler(lambda:int(stop.is_set()),10000)
                send(sid,ready=True,hit=hit,key=key,size=before[1])
                while not stop.is_set():
                    req=inbox.get()
                    if req is None:break
                    if mark(p)!=before:raise ValueError('远端报告已改变，请重新加载')
                    results=[]
                    for item in req['batch']:
                        task=item['id']
                        cancelled=tasks[task]
                        con.set_progress_handler(lambda:int(stop.is_set() or cancelled.is_set()),10000)
                        try:
                            if stop.is_set():break
                            if cancelled.is_set():continue
                            rows=execute(con,item['sql'],item.get('quantiles'))
                            if len(rows)>500 and item.get('bins'):
                                rows=[dict(density=execute(con,item['bins']))]
                            results.append(dict(id=item['id'],rows=rows))
                        except Exception as e:results.append(dict(id=item['id'],error=str(e)[:200]))
                        finally:tasks.pop(task,None)
                    if results:send(sid,results=results)
            finally:
                con.close()
        manage('trim')
    except Exception as error:send(sid,error=str(error)[:220])

sessions={}
for line in sys.stdin:
    req=json.loads(zlib.decompress(base64.b64decode(line[1:])) if line.startswith('Z') else line)
    sid=req['sid']
    if 'open' in req:
        q=queue.Queue()
        stop=threading.Event()
        tasks={}
        sessions[sid]=(q,stop,tasks)
        threading.Thread(target=serve,args=(sid,req['open'],q,stop,tasks)).start()
    elif sid in sessions:
        q,stop,tasks=sessions[sid]
        if 'close' in req:
            sessions.pop(sid)
            stop.set()
            q.put(None)
        elif 'cancel' in req:
            event=tasks.get(req['cancel'])
            if event:event.set()
        else:
            for item in req['batch']:tasks[item['id']]=threading.Event()
            q.put(req)
for q,stop,tasks in sessions.values():
    stop.set()
    q.put(None)
