// Plain text fragments only. Never interpret document HTML or create external links.
const clean = (value) => value.trim().replace(/\*\*/g, '');
export function siAnswerBlocks(value) {
 const lines = value.split(/\r?\n/);
 const out = [];
 const cells = (line) => line.trim().slice(1,-1).split('|').map(clean);
 const row = (line) => /^\s*\|.*\|\s*$/.test(line ?? '');
 const separator = (line) => row(line) && cells(line).every(cell => /^:?-{3,}:?$/.test(cell));
 for (let i=0;i<lines.length;i++) {
  const line=lines[i].trim();
  if (!line) continue;
  if(row(line)&&separator(lines[i+1])){
   const columns=cells(line);
   const rows=[];i++;
   while(row(lines[i+1])) {
    const next=cells(lines[++i]);
    if(next.length===columns.length)rows.push(next);
    else break;
   }
   out.push({type:'table',columns,rows});continue;
  }
  if(/^#{1,4}\s+/.test(line))out.push({type:'heading',text:clean(line.replace(/^#{1,4}\s+/,''))});
  else out.push({type:'text',text:clean(line.replace(/^[-*]\s+/,'• '))});
 }
 return out;
}
