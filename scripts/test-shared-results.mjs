import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { QueryClient, QueryObserver } from '@tanstack/react-query'

const source=readFileSync(new URL('../src/services/sharedResults.ts',import.meta.url),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
 .replaceAll('import.meta.env.VITE_SUPABASE_URL',JSON.stringify('https://test.example'))
 .replaceAll('import.meta.env.VITE_SUPABASE_ANON_KEY',JSON.stringify('public-key'))
const {getSharedStudentResult}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
const token='11111111-1111-1111-1111-111111111111'
const payload={exam:{id:'exam'},student:{id:'student'},summary:{gpa:4},subjects:[]}
const originalFetch=globalThis.fetch,originalTimeout=globalThis.setTimeout
try {
 let request
 globalThis.fetch=async(url,options)=>{request={url,options};return {ok:true,json:async()=>payload}}
 assert.deepEqual(await getSharedStudentResult(token),payload)
 assert.equal(request.url,'https://test.example/rest/v1/rpc/get_shared_student_result')
 assert.deepEqual(request.options.headers,{apikey:'public-key','Content-Type':'application/json'})
 assert.deepEqual(JSON.parse(request.options.body),{p_token:token})
 assert.ok(request.options.signal instanceof AbortSignal)
 await assert.rejects(getSharedStudentResult('broken-link'),/link is invalid/)
 globalThis.fetch=async()=>({ok:false,json:async()=>({message:'This result link is invalid, expired, or revoked'})})
 await assert.rejects(getSharedStudentResult(token),/expired, or revoked/)
 globalThis.fetch=async()=>({ok:false,json:async()=>({code:'57014',message:'canceling statement due to statement timeout'})})
 await assert.rejects(getSharedStudentResult(token),/result took too long/)
 globalThis.fetch=async()=>({ok:true,json:async()=>({exam:null})})
 await assert.rejects(getSharedStudentResult(token),/result is unavailable/)
 globalThis.fetch=async()=>{throw new TypeError('Failed to fetch')}
 await assert.rejects(getSharedStudentResult(token),/Unable to connect/)
 globalThis.fetch=(_url,{signal})=>new Promise((_resolve,reject)=>{const fail=()=>reject(new DOMException('Aborted','AbortError'));if(signal.aborted)fail();else signal.addEventListener('abort',fail,{once:true})})
 globalThis.setTimeout=(fn,ms,...args)=>{assert.equal(ms,20000);return originalTimeout(fn,5,...args)}
 await assert.rejects(getSharedStudentResult(token),/Loading timed out/)
 globalThis.setTimeout=originalTimeout
 const controller=new AbortController();controller.abort()
 await assert.rejects(getSharedStudentResult(token,controller.signal),error=>error.name==='AbortError')

 // The app cache is cleared during login hydration. It must not own a parent-link query.
 const appClient=new QueryClient(),publicClient=new QueryClient()
 let resolveResponse
 globalThis.fetch=()=>new Promise(resolve=>{resolveResponse=()=>resolve({ok:true,json:async()=>payload})})
 const observer=new QueryObserver(publicClient,{queryKey:['shared-result',token],queryFn:({signal})=>getSharedStudentResult(token,signal),networkMode:'always',retry:false})
 const loaded=new Promise((resolve,reject)=>{const unsubscribe=observer.subscribe(result=>{if(result.isSuccess){unsubscribe();resolve(result.data)}else if(result.isError){unsubscribe();reject(result.error)}})})
 appClient.clear();resolveResponse()
 assert.deepEqual(await loaded,payload)
 appClient.clear();publicClient.clear()
 const page=readFileSync(new URL('../src/features/results/SharedResultPage.tsx',import.meta.url),'utf8')
 assert.match(page,/}, sharedResultQueryClient\)/)
 assert.match(page,/Try again/)
 assert.match(page,/networkMode: 'always'/)
 console.log('Passed public token requests without saved credentials, invalid/expired links, missing data, network errors, timeout, cancellation, and in-flight results surviving app-cache clearing.')
} finally {globalThis.fetch=originalFetch;globalThis.setTimeout=originalTimeout}
