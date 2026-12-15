// Staged browser adapter; the existing editor and IndexedDB shelf do not import it.
export function teamDraftClient({endpoint,token,writeRecovery,removeRecovery,fetcher=fetch}){
  async function request(path,{method='GET',body,mime,operation,signal}={}){
    if(!token())throw Object.assign(Error('請登入'),{code:'authentication_required'});
    const response=await fetcher(new URL(path,endpoint),{method,body,signal,credentials:'omit',cache:'no-store',redirect:'error',
      headers:{Authorization:'Bearer '+token(),...(mime?{'Content-Type':mime}:{}),...(operation?{'Idempotency-Key':operation}:{})}});
    if(!response.ok){const payload=await response.json().catch(()=>null);throw Object.assign(Error('草稿未同步'),{code:payload?.code,status:response.status});}
    return response;
  }
  // Call only from Save or explicit Retry. Queue this record locally BEFORE attempting any upload.
  async function save(item,{signal}={}){
    const {id,operation,draft,assets}=item;
    if(!await writeRecovery(item))return {synced:false,recovered:false,label:'草稿未儲存，請勿關閉此頁'};
    try{
      for(const {id:mediaId,blob} of assets)await request('/team-drafts/'+id+'/media/'+mediaId,{method:'PUT',body:blob,mime:blob.type,signal});
      const result=await(await request('/team-drafts/'+id,{method:'PUT',mime:'application/json',body:JSON.stringify(draft),operation,signal})).json();
      try{await removeRecovery(id,operation);}catch{} // Exact-operation conditional removal; a newer pending save must survive.
      return {synced:true,label:'團隊共用',result};
    }catch(error){
      return {synced:false,recovered:true,conflict:error.status===409&&error.code==='revision_conflict',label:'僅此裝置，尚未同步',error:error.code??'network_error'};
    }
  }
  async function mediaBlob(draftId,id,{signal}={}){return (await request('/team-drafts/'+draftId+'/media/'+id,{signal})).blob()}
  return {save,mediaBlob};
}
