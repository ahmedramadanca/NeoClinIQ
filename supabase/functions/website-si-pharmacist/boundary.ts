const privateQuestionPattern=/https?:\/\/|\bwww\.|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b(?:patient name|health card|address|phone number|mrn|dob|date of birth|account id|password)\b|(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}|\b\d{4}-\d{2}-\d{2}\b|\b(?:Mr|Mrs|Ms|Miss)\.?\s+[A-Z][a-z]+\b/i;
const privateExcerptPattern=/https?:\/\/\S*|\bwww\.\S*|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}|\b(?:Mr|Mrs|Ms|Miss)\.?\s+[A-Z][a-z]+\b/gi;

export const approvedQAQuestion=(value:string)=>
 typeof value==='string'&&value.length>=8&&value.length<=1200&&!privateQuestionPattern.test(value)&&
 !/[^\S \r\n\t]|[\x00-\x08\x0b\x0c\x0e-\x1f]|[\u200b-\u200f\u202a-\u202e]/.test(value);

type RecordRow={document_id?:unknown;passage_number?:unknown;title?:unknown;passage_text?:unknown};
export type SIExcerpt={ref:number;title:string;text:string};

function cleanTitle(value:unknown){
 if(typeof value!=='string'||value.trim().length===0||value.length>180||/[\\<>@]|https?:|www\./i.test(value))return 'Indexed SI reference';
 return value.replace(/[\r\n\t]+/g,' ').trim();
}

function cleanExcerpt(value:string){
 return value.replace(privateExcerptPattern,'[redacted]').replace(/[\u200b-\u200f\u202a-\u202e]/g,'').trim();
}

export function siSearchTerms(question:string):string[]{
 const ignored=new Set([
  'what','when','where','who','why','how','explain','which','this','that','between','with','from','about','please','tell',
  'question','approach','clinical','patient','difference','practice','education','describe','compare','identify','provide',
  'study','guide','guidelines','reference','does','the','and','for','are','was','were','into','than','then','most','likely',
  'following','correct','answer','option','options','treat','treating','treated','treatment','treatments','therapy','therapies',
  'management','manage','managing','medication','medications','recommendation','recommendations','overview','condition','general'
 ]);
 return [...new Set(question.toLowerCase().match(/[a-z][a-z0-9-]{1,}/g)??[])]
  .filter(term=>term.length>=2&&!ignored.has(term)).slice(0,32);
}

export function outboundSIExcerpts(question:string,records:RecordRow[],maxSources=3):SIExcerpt[]{
 if(!approvedQAQuestion(question)||!Number.isSafeInteger(maxSources)||maxSources<1||maxSources>3)return [];
 const terms=siSearchTerms(question);
 if(!terms.length)return [];
 const chosen:SIExcerpt[]=[];const seen=new Set<string>();
 for(const row of records){
  if(typeof row.document_id!=='string'||seen.has(row.document_id)||typeof row.passage_text!=='string'||row.passage_text.length<64)continue;
  const cleaned=cleanExcerpt(row.passage_text);
  const lower=cleaned.toLowerCase();
  const at=terms.map(term=>lower.indexOf(term)).filter(index=>index>=0).sort((a,b)=>a-b)[0];
  if(at===undefined)continue;
  const width=Math.min(800,Math.max(160,Math.floor(cleaned.length/2)));
  const start=Math.min(Math.max(0,at-Math.floor(width/3)),Math.max(0,cleaned.length-width));
  const text=cleaned.slice(start,start+width).trim();
  if(text.length<64)continue;
  seen.add(row.document_id);
  chosen.push({ref:chosen.length+1,title:cleanTitle(row.title),text});
  if(chosen.length>=maxSources)break;
 }
 return chosen;
}

export function safeSICitations(rows:SIExcerpt[],cited:Set<number>){
 return rows.filter(row=>cited.has(row.ref)).map(({ref,title})=>({ref,title,collection:null,passageNumber:null}));
}

const citationGroup='(\\d+(?:\\s*[-–]\\s*\\d+)?(?:\\s*,\\s*\\d+(?:\\s*[-–]\\s*\\d+)?)*)';

export function normalizeSICitationGroups(answer:string,sourceCount:number):string{
 if(!Number.isSafeInteger(sourceCount)||sourceCount<1||sourceCount>3)throw new Error('Invalid citation source count');
 let normalized=answer
  .replace(new RegExp('(?:\\[|\\(|【)\\s*(?:source|ref(?:erence)?)\\s*#?\\s*'+citationGroup+'\\s*(?:\\]|\\)|】)','gi'),'[$1]')
  .replace(new RegExp('【\\s*'+citationGroup+'\\s*】','g'),'[$1]');
 normalized=normalized.replace(new RegExp('\\[\\s*'+citationGroup+'\\s*\\]','g'),(_match,group:string)=>{
  if(group.length>80)throw new Error('Invalid citation group');
  const refs=new Set<number>();
  for(const part of group.split(',')){
   const bounds=part.trim().split(/\s*[-–]\s*/).map(Number),first=bounds[0],last=bounds[1]??first;
   if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<1||last<first||last>sourceCount)throw new Error('Invalid citation ordinal');
   for(let ref=first;ref<=last;ref++)refs.add(ref);
  }
  return [...refs].map(ref=>'['+ref+']').join(' ');
 });
 return normalized;
}
