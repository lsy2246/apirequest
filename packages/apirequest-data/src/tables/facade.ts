export const tableFacade = String.raw`
const db=Object.freeze({
  now:()=>new Date().toISOString(),
  scope:()=>scope,
  transaction:async fn=>fn(db),
  file(table){
    const access=(op,fields)=>{
      const result=JSON.parse(perform(JSON.stringify({...fields,table,op})));
      if(result.error)throw Error(result.error);
      return result.value;
    };
    return Object.freeze({get:id=>access('download',{id}),upload:file=>access('upload',file)});
  },
  table(table){
    const run=(op,params={})=>{
      const result=JSON.parse(perform(JSON.stringify({...params,table,op})));
      if(result.error)throw Error(result.error);
      return result.value;
    };
    return Object.freeze({
      get:id=>run('get',{id}),find:options=>run('find',options),
      count:where=>run('count',{where}),findOne:where=>run('findOne',{where}),
      insert:(data,options)=>run('insert',{...options,data}),
      insertMany:items=>run('insertMany',{items}),
      update:(id,data,options)=>run('update',{...options,id,data}),
      upsert:(key,data,options)=>run('upsert',{...options,key,data}),
      delete:(id,options)=>run('delete',{...options,id}),
      increment:(id,field,by=1)=>run('increment',{id,field,by})
    })
  }
});
`
