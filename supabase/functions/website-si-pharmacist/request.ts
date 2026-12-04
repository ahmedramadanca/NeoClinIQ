export async function readSIRequest(request:Request,limit:number):Promise<Record<string,unknown>|null>{
 if(!request.body||!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')??''))return null;
 const reader=request.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});let total=0,raw='';
 try{
  for(;;){const chunk=await reader.read();if(chunk.done)break;total+=chunk.value.length;if(total>limit){void reader.cancel().catch(()=>{});return null;}raw+=decoder.decode(chunk.value,{stream:true});}
  const value=JSON.parse(raw+decoder.decode());return value&&typeof value==='object'&&!Array.isArray(value)?value:null;
 }catch{return null;}
}
