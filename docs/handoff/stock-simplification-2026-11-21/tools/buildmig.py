#!/usr/bin/env python3
"""buildmig.py BODY.sql OUT.sql PREV_VERSION PREV_NAME TAG
Wraps BODY (statements, no begin/commit) in begin/commit, dry-runs it in a rolled-back transaction on the disposable
DB to compute the new C1-C7 boundary graph hash, and appends the fixed-literal repin block."""
import subprocess,sys,re,os
body_f,out_f,prev_v,prev_n,tag=sys.argv[1:6]
C="supabase_db_rcss-s14-internal-luna-wux-20261119"
REPO="/Users/siyazingcaqithi/Documents/rcss-post-activation-costing"
def psql(sql, flags=("-XAt",)):
    return subprocess.run(["docker","exec","-i",C,"psql","-U","postgres",*flags],input=sql,capture_output=True,text=True)
ident=subprocess.run(["docker","inspect",C,"--format","{{index .Config.Labels \"com.supabase.cli.project\"}}"],capture_output=True,text=True).stdout.strip()
assert ident=="rcss-s14-internal-luna-wux-20261119", ident
old=re.search(r"'([0-9a-f]{64})'",psql("select pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure)").stdout).group(1)
tmpl=open(REPO+"/supabase/migrations/20261121120000_luna_cost_aware_opening_review_fixes.sql").read()
blk=tmpl[tmpl.index("do $cost_aware_opening_review_manifest_repin$"):tmpl.rindex("commit;")]
hq=open("/tmp/hash_q.sql").read()
body=open(body_f).read()
dry=psql("begin;\n"+body+"\n"+hq+"\nrollback;\n",("-Xq","-v","ON_ERROR_STOP=1"))
m=re.search(r"GRAPH (\d+) ([0-9a-f]{64})",dry.stderr+dry.stdout)
if not m: print("DRY RUN FAILED\n",dry.stderr[-1500:]); sys.exit(1)
new=m.group(2); print("count",m.group(1),"old",old,"new",new)
if new==old:
    repin=""
else:
    b=blk.replace("cost_aware_opening_review",tag)
    b=b.replace("7dbc30c21728b0629ca33c7d3489fb230da3a8e631587c3328bfe7cb8171a4ec",new)
    b=b.replace("70240906185c3c3aaae15151fee5c31bd6f9734515ec17a4f0b126099da585d7",old)
    b=b.replace("'20261121110000'","'"+prev_v+"'")
    b=b.replace("luna_cost_aware_opening_c1c7_manifest_repin",prev_n)
    repin="\n-- Re-pin the C1-C7 boundary fingerprint (pinned pipeline functions were patched above).\n"+b
open(out_f,"w").write("begin;\n\n"+body.rstrip()+"\n"+repin+"\ncommit;\n")
print("wrote",out_f)
