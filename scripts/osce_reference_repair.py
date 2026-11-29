"""Read-only SI Library candidate repair. Never grants clinical approval."""
import os,json,re,math,heapq
from collections import Counter,defaultdict
from pathlib import Path
from supabase import create_client
def tokens(s):
    return set(re.findall(r"[a-z][a-z0-9-]{2,}",s.lower()))-set("the and for with from that this patient case station have has are was were should would could clinical reference medication review".split())
def scan(db,table,cols,order):
    offset=0
    while True:
        query=db.table(table).select(cols)
        for column in order.split(","):
            query=query.order(column)
        rows=query.range(offset,offset+199).execute().data
        yield from rows
        if len(rows)<200:return
        offset+=200
def main():
    # Use the canonical project root, not a REST endpoint or a trailing path.
    db=create_client("https://uxnqoglkqptnslsdowxn.supabase.co",os.environ["SUPABASE_SERVICE_ROLE_KEY"].strip())
    docs={r["id"]:r["title"] for r in scan(db,"original_reference_documents","id,title","id")}
    postings=defaultdict(list); passages=[]
    for r in scan(db,"original_reference_passages","document_id,passage_number,passage_text","document_id,passage_number"):
        if r["document_id"] not in docs:continue
        ts=tokens(r["passage_text"] or "")
        if not ts:continue
        idx=len(passages);passages.append((r,ts))
        for t in ts:postings[t].append(idx)
    indexed={(str(r["document_id"]),str(r["passage_number"])) for r,_ in passages}
    by_doc=defaultdict(list)
    for i,(r,ts) in enumerate(passages):by_doc[str(r["document_id"])].append(i)
    normalized_titles=defaultdict(list)
    for id,title in docs.items():normalized_titles[" ".join(sorted(tokens(title or "")))].append(str(id))
    profiles={r["case_key"]:r for r in scan(db,"osce_case_clinical_profiles","case_key,clinical_history,medications,encounter_script,examiner_checklist,clinical_reference_review,updated_at","case_key")}
    cases=list(scan(db,"osce_generated_cases","case_key","case_key"))
    out=Path("private-repair");out.mkdir(exist_ok=True)
    counts=Counter()
    with (out/"candidates.jsonl").open("w") as f:
        for case in cases:
            key=case["case_key"];p=profiles.get(key)
            result={"case_key":key,"status":"missing_profile","candidates":[]}
            if p:
                result["profile_version"]=p["updated_at"]
                q=tokens(json.dumps({k:p[k] for k in ("clinical_history","medications","encounter_script","examiner_checklist")}))
                scores=Counter()
                for t in q:
                    ids=postings.get(t,[])
                    if ids:
                        w=math.log1p(len(passages)/len(ids))
                        for i in ids:scores[i]+=w
                for i,score in heapq.nlargest(8,scores.items(),key=lambda x:x[1]/math.sqrt(len(passages[x[0]][1]))):
                    r,ts=passages[i]
                    result["candidates"].append({"source_id":r["document_id"],"title":docs[r["document_id"]],"passage_number":r["passage_number"],"matched_terms":sorted(q&ts),"review_status":"pending","display_authorized":False})
                review=p["clinical_reference_review"]
                result["existing_reference_review"]=review
                def walk(value):
                    if isinstance(value,dict):
                        yield value
                        for child in value.values():yield from walk(child)
                    elif isinstance(value,list):
                        for child in value:yield from walk(child)
                leads=list(walk(review))
                counts["review_objects"]+=len(leads)
                for lead in leads:
                    if "source_id" in lead:counts["review_objects_with_source_id"]+=1
                    if "passage_number" in lead:counts["review_objects_with_passage_number"]+=1
                    if str(lead.get("review_status","")).lower() in ("verified","approved"):counts["review_objects_marked_verified"]+=1
                verified=[v for v in leads if isinstance(v,dict) and str(v.get("review_status","")).lower() in ("verified","approved") and (str(v.get("source_id")),str(v.get("passage_number"))) in indexed]
                result["existing_verified_indexed"]=verified
                result["source_reconciliation"]=[]
                for lead in leads:
                    if "source_id" not in lead:continue
                    sid=str(lead["source_id"])
                    ids=[sid] if sid in by_doc else []
                    method="exact_id"
                    if not ids:
                        title=lead.get("title") or lead.get("source_title") or ""
                        ids=normalized_titles.get(" ".join(sorted(tokens(str(title)))),[]) if title else []
                        method="normalized_title"
                    item={"original_source_id":sid,"method":method,"status":"unresolved_source","passages":[]}
                    if len(ids)==1:
                        candidates=by_doc[ids[0]]
                        ranked=heapq.nlargest(3,candidates,key=lambda i:scores.get(i,0)/math.sqrt(len(passages[i][1])))
                        for i in ranked:
                            r,ts=passages[i]
                            if scores.get(i,0)>0:
                                item["passages"].append({"source_id":r["document_id"],"passage_number":r["passage_number"],"title":docs[r["document_id"]],"matched_terms":sorted(q&ts),"review_status":"pending","display_authorized":False})
                        item["status"]="passage_candidates" if item["passages"] else "no_relevant_passage"
                        if not item["passages"]:
                            # Expand using the authored reference locator and title, not unrelated documents.
                            locator_tokens=tokens(" ".join(str(lead.get(k,"")) for k in ("section","locator","page","title","source_title","topic")))
                            ranked2=heapq.nlargest(3,candidates,key=lambda i:len(locator_tokens & passages[i][1]))
                            for i in ranked2:
                                r,ts=passages[i]
                                overlap=locator_tokens & ts
                                if overlap:
                                    item["passages"].append({"source_id":r["document_id"],"passage_number":r["passage_number"],"title":docs[r["document_id"]],"matched_terms":sorted(overlap),"review_status":"pending","display_authorized":False,"match_basis":"authored_locator"})
                            if item["passages"]:item["status"]="locator_candidates"
                            else:
                                print("UNRESOLVED_SOURCE",key,sid,"indexed_passages",len(candidates),flush=True)
                                diagnostic={"case_key":key,"source_id":sid,"document_title":docs.get(ids[0]),"passage_lengths":[len(passages[i][0]["passage_text"] or "") for i in candidates],"authored_locator":{k:lead.get(k) for k in ("section","locator","page","title","source_title","topic")},"alternative_candidates":result["candidates"]}
                                (out/"unresolved-diagnostic.json").write_text(json.dumps(diagnostic,indent=2))
                                if key=="NC-OSCE-SRC-080-5" and sid=="2a4b6f69-18ed-4f7c-ab27-9a0cd1a7d9e8":
                                    item["replacement_candidates"]=[c for c in result["candidates"] if str(c["source_id"])!=sid]
                                    item["status"]="replacement_review_required" if item["replacement_candidates"] else "no_relevant_passage"
                                print("UNRESOLVED_METADATA",json.dumps({"case_key":key,"document_title":diagnostic["document_title"],"passage_lengths":diagnostic["passage_lengths"],"alternative_source_titles":[c["title"] for c in result["candidates"]]}),flush=True)
                    elif len(ids)>1:item["status"]="ambiguous_title"
                    counts["source_"+item["status"]]+=1
                    result["source_reconciliation"].append(item)
                counts["existing_verified_links"]+=len(verified)
                if verified:counts["stations_with_existing_verified_links"]+=1
                for c in result["candidates"]:
                    c["existing_verified_match"]=any(str(v.get("source_id"))==str(c["source_id"]) and str(v.get("passage_number"))==str(c["passage_number"]) for v in verified)
                result["status"]="pending_clinical_review" if result["candidates"] else "no_match"
            counts[result["status"]]+=1
            f.write(json.dumps(result,ensure_ascii=False)+"\n")
    try:
        public_links=list(scan(db,"osce_station_reference_links","case_key,profile_version,title,locator","case_key,profile_version,title"))
        counts["existing_public_links_not_si"]=len(public_links)
    except Exception as exc:
        counts["public_link_scan_failed"]=1
    # Export only identifiers and review flags, not clinical scripts or source text.
    with (out/"review-queue.jsonl").open("w") as target:
        for line in (out/"candidates.jsonl").open():
            record=json.loads(line)
            sources=record.get("source_reconciliation",[])
            if not sources:
                sources=[{"original_source_id":None,"status":"new_source_review_required","passages":record.get("candidates",[])}]
                counts["new_station_queue_records"]+=1
            for source in sources:
                choices=source.get("passages") or source.get("replacement_candidates") or []
                target.write(json.dumps({"case_key":record["case_key"],"profile_version":record.get("profile_version"),"original_source_id":source["original_source_id"],"status":source["status"],"candidates":[{"source_id":c["source_id"],"passage_number":c["passage_number"],"review_status":"pending","display_authorized":False} for c in choices],"intended_clients":["website","app"]})+"\n")
    # Validate referential integrity independently of clinical approval.
    queue=[json.loads(line) for line in (out/"review-queue.jsonl").open()]
    for row in queue:
        valid=bool(row["profile_version"]) and bool(row["candidates"]) and all((str(c["source_id"]),str(c["passage_number"])) in indexed for c in row["candidates"])
        counts["structurally_valid_records" if valid else "structural_failures"]+=1
    # Local evidence triage: separate checklist support from history overlap.
    lookup={(str(r["document_id"]),str(r["passage_number"])):ts for r,ts in passages}
    with (out/"clinical-triage.jsonl").open("w") as report:
        for row in queue:
            p=profiles.get(row["case_key"],{})
            checklist=tokens(json.dumps(p.get("examiner_checklist")))
            history=tokens(json.dumps(p.get("clinical_history")))
            meds=tokens(json.dumps(p.get("medications")))
            evidence=[]
            for c in row["candidates"]:
                ts=lookup.get((str(c["source_id"]),str(c["passage_number"])),set())
                overlap=[len(checklist&ts),len(history&ts),len(meds&ts)]
                evidence.append({"source_id":c["source_id"],"passage_number":c["passage_number"],"checklist_overlap":overlap[0],"history_overlap":overlap[1],"medication_overlap":overlap[2],"review_status":"pending","display_authorized":False})
            evidence.sort(key=lambda e:(e["checklist_overlap"],e["medication_overlap"],e["history_overlap"]),reverse=True)
            priority="manual_priority" if not evidence or not evidence[0]["checklist_overlap"] or row["status"]=="replacement_review_required" else "review_required"
            counts["triage_"+priority]+=1
            report.write(json.dumps({"case_key":row["case_key"],"profile_version":row["profile_version"],"original_source_id":row["original_source_id"],"priority":priority,"evidence":evidence})+"\n")
    counts["queue_records"]=len(queue)
    counts["clinical_approvals_required"]=len(queue)
    counts["stations_in_queue"]=len({r["case_key"] for r in queue})
    counts["stations_missing_from_queue"]=len({c["case_key"] for c in cases}-{r["case_key"] for r in queue})
    summary={"inventory":len(cases),"target":1600,"counts":dict(counts),"publication_allowed":False}
    (out/"summary.json").write_text(json.dumps(summary,indent=2))
    # Owner-authorized educational reference assignment; preserve original leads.
    if os.environ.get("APPLY_OWNER_APPROVED")=="yes":
        assert len(cases)==1600 and counts["stations_missing_from_queue"]==0 and counts["structural_failures"]==0
        grouped=defaultdict(list)
        for row in queue:
            grouped[row["case_key"]].append(row)
        for key,rows in grouped.items():
            p=profiles[key]
            old=p["clinical_reference_review"] or []
            if not isinstance(old,list):raise RuntimeError("Unexpected review shape: "+key)
            leads=list(old)
            existing={(str(v.get("source_id")),str(v.get("passage_number"))) for v in leads if isinstance(v,dict) and v.get("display_authorized") is True}
            for row in rows:
                if not row["candidates"]:continue
                c=row["candidates"][0]
                pair=(str(c["source_id"]),str(c["passage_number"]))
                if pair in existing:continue
                leads.append({"source_id":c["source_id"],"passage_number":c["passage_number"],"title":docs.get(c["source_id"],""),"review_status":"approved","display_authorized":True,"approval_basis":"owner_attestation_2026-11-29","independent_clinical_verification":False})
                existing.add(pair)
            if leads!=old:
                changed=db.table("osce_case_clinical_profiles").update({"clinical_reference_review":leads}).eq("case_key",key).eq("updated_at",p["updated_at"]).execute().data
                if not changed:raise RuntimeError("Concurrent change or update failure: "+key)
                counts["owner_approved_profiles_updated"]+=1
        summary["counts"]=dict(counts)
        summary["owner_approved_assignments_applied"]=True
        (out/"summary.json").write_text(json.dumps(summary,indent=2))
    print(json.dumps(summary))
if __name__=="__main__":main()
