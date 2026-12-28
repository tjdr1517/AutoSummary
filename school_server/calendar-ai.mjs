import { explicitCache, efforts } from './calendar-models.mjs'

const day = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10)
const headersFor = (provider,token) => ({
  'content-type':'application/json',
  ...(provider==='openai'?{authorization:'Bearer '+token}:provider==='anthropic'?
    {'x-api-key':token,'anthropic-version':'2023-06-01'}:{'x-goog-api-key':token})
})

export function aiSettings(c,input,check) {
  const strengths={}
  for(const provider of ['openai','anthropic','gemini']) {
    const level=input.effort?.[provider] ?? c.effort?.[provider] ?? 'auto'
    check(efforts(provider,c.models[provider]).includes(level),'모델의 추론 강도를 다시 선택하세요.')
    strengths[provider]=level
  }
  const guidance=input.guidance ?? c.guidance ?? ''
  check(typeof guidance==='string' && guidance.length<=4000,'추가 분석 지침은 4,000자까지 가능합니다.')
  const monthlyLimit=input.monthlyLimit ?? c.monthlyLimit ?? 0
  check(Number.isSafeInteger(monthlyLimit) && monthlyLimit>=0 && monthlyLimit<=1000000,'월간 한도를 0~1,000,000 사이의 정수로 입력하세요.')
  return {effort:strengths,guidance:guidance.trim(),monthlyLimit,cache:(input.cache ?? c.cache)===true}
}

function tokens(provider,result) {
  const usage=result.usage || result.usageMetadata || {}
  const count=n=>Number.isSafeInteger(n)&&n>0?n:0
  if(provider==='anthropic') {
    const cached=count(usage.cache_read_input_tokens), written=count(usage.cache_creation_input_tokens)
    return {input:count(usage.input_tokens)+cached+written,cached,written,output:count(usage.output_tokens)}
  }
  if(provider==='gemini') return {input:count(usage.promptTokenCount),cached:count(usage.cachedContentTokenCount),written:0,
    output:count(usage.candidatesTokenCount)+count(usage.thoughtsTokenCount)}
  const details=usage.input_tokens_details || usage.prompt_tokens_details
  return {input:count(usage.input_tokens ?? usage.prompt_tokens),cached:count(details?.cached_tokens),
    written:count(details?.cache_write_tokens),output:count(usage.output_tokens ?? usage.completion_tokens)}
}

export function calendarAI({db,check,remote,secret,prompt}) {
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_ai_usage(
    id INTEGER PRIMARY KEY, day TEXT NOT NULL, user_id TEXT NOT NULL, provider TEXT NOT NULL,
    model TEXT NOT NULL, action TEXT NOT NULL, ok INTEGER DEFAULT 0, input INTEGER DEFAULT 0,
    cached INTEGER DEFAULT 0, written INTEGER DEFAULT 0, output INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS calendar_usage_day ON calendar_ai_usage(day)`)
  function usage(c,month=day().slice(0,7)) {
    check(typeof month==='string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(month),'조회 월을 확인하세요.')
    const rows=db.prepare(`SELECT a.day, a.user_id AS userId, COALESCE(u.name,'삭제된 계정') AS name,
      a.provider,a.model,COUNT(*) AS calls,SUM(a.ok) AS success,SUM(a.action='test') AS tests,
      SUM(a.input) AS input,SUM(a.output) AS output,SUM(a.cached) AS cached,SUM(a.written) AS written
      FROM calendar_ai_usage a LEFT JOIN users u ON u.id=a.user_id WHERE day BETWEEN ? AND ?
      GROUP BY a.day,a.user_id,a.provider,a.model ORDER BY a.day DESC,name`).all(month+'-01',month+'-31')
    return {month,rows,limit:c.monthlyLimit||0}
  }
  async function models(c,provider) {
    const headers=headersFor(provider,secret(c,provider)), ids=new Set()
    const signal=AbortSignal.timeout(20000)
    let next=''
    for(let page=0;page<20;page++) {
      const url=new URL(provider==='openai'?'https://api.openai.com/v1/models':provider==='anthropic'?
        'https://api.anthropic.com/v1/models':'https://generativelanguage.googleapis.com/v1beta/models')
      if(provider==='anthropic') url.searchParams.set('limit','100')
      if(provider==='gemini') url.searchParams.set('pageSize','100')
      if(next) url.searchParams.set(provider==='anthropic'?'after_id':'pageToken',next)
      const response=await remote(url.toString(),{headers},signal,'모델 목록 조회')
      for(const item of (provider==='gemini'?response.models:response.data) || []) {
        const id=provider==='gemini'?item.name?.replace(/^models\//,''):item.id
        if(!id || !/^[a-zA-Z0-9_.:-]{1,120}$/.test(id)) continue
        if(provider==='openai' && !/^(?:gpt-|o[134]|ft:)/.test(id)) continue
        if(provider==='gemini' && !item.supportedGenerationMethods?.includes('generateContent')) continue
        if(!/audio|realtime|transcribe|image|tts|embedding|moderation/i.test(id)) ids.add(id)
      }
      next=provider==='anthropic'?(response.has_more && response.last_id):response.nextPageToken
      if(!next) break
    }
    return [...ids].sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
  }

  async function generate(c,input,user,parse) {
    const test=input.action==='test', provider=c.provider, model=c.models[provider], token=secret(c,provider)
    const effort=c.effort?.[provider] || 'auto'
    check(model,'사용할 모델 ID를 입력하세요.')
    check(test || (typeof input.text==='string' && input.text.trim() && input.text.length<=60000),'문서 본문은 1~60,000자로 입력하세요.')
    const headers=headersFor(provider,token)
    const content=JSON.stringify({document:test?'2026년 3월 2일 10:00 테스트 회의':input.text})
    const system=prompt+(c.guidance?'\n학교 추가 지침 (위 JSON 형식과 개인정보 제외 원칙을 유지한다)\n'+c.guidance:'')
    const limit=test?2048:12000
    const reasoning=effort!=='auto'
    let url,body,raw
    if(provider==='openai' && explicitCache(provider,model)) {
      url='https://api.openai.com/v1/responses'
      const block={type:'input_text',text:system}
      if(c.cache) block.prompt_cache_breakpoint={mode:'explicit'}
      body={model,input:[{role:'developer',content:[block]},{role:'user',content:content}],store:false,
        max_output_tokens:limit,prompt_cache_options:{mode:'explicit',ttl:'30m'}}
      if(reasoning) body.reasoning={effort}
      raw=r=>r.output?.flatMap(o=>o.content||[]).filter(o=>o.type==='output_text').map(o=>o.text).join('')
    } else if(provider==='openai') {
      url='https://api.openai.com/v1/chat/completions'
      body={model,messages:[{role:'system',content:system},{role:'user',content}],max_completion_tokens:limit,store:false}
      if(reasoning) body.reasoning_effort=effort
      raw=r=>r.choices?.[0]?.message?.content
    } else if(provider==='anthropic') {
      url='https://api.anthropic.com/v1/messages'
      body={model,system:c.cache?[{type:'text',text:system,cache_control:{type:'ephemeral'}}]:system,
        messages:[{role:'user',content}],max_tokens:limit}
      if(reasoning) {
        body.output_config={effort}
        if(!model.startsWith('claude-opus-4-5')) body.thinking={type:'adaptive'}
      }
      raw=r=>r.content?.filter(p=>p.type==='text').map(p=>p.text).join('')
    } else {
      url='https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent'
      body={system_instruction:{parts:[{text:system}]},contents:[{role:'user',parts:[{text:content}]}],
        generationConfig:{responseMimeType:'application/json',maxOutputTokens:limit}}
      if(reasoning) body.generationConfig.thinkingConfig=model.startsWith('gemini-2.5')?
        {thinkingBudget:Math.min(limit-512,{low:512,medium:2048,high:8192}[effort])}:{thinkingLevel:effort.toUpperCase()}
      raw=r=>r.candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('')
    }
    const today=day(),month=today.slice(0,7)
    const reservation=db.prepare(`INSERT INTO calendar_ai_usage(day,user_id,provider,model,action)
      SELECT ?,?,?,?,? WHERE ?=0 OR (SELECT COUNT(*) FROM calendar_ai_usage WHERE day BETWEEN ? AND ? ) < ?`)
      .run(today,user.id,provider,model,input.action,c.monthlyLimit||0,month+'-01',month+'-31',c.monthlyLimit||0)
    check(reservation.changes,'학교 월간 AI 호출 한도에 도달했습니다.',429)
    let counts={input:0,cached:0,written:0,output:0},ok=0
    const start=Date.now()
    try {
      const result=await remote(url,{method:'POST',headers,body:JSON.stringify(body)},AbortSignal.timeout(140000),
        test?'API 연결 테스트':'AI 일정 분석')
      counts=tokens(provider,result)
      const events=parse(raw(result),test?'테스트 회의':input.text)
      ok=1
      return test?{model,ms:Date.now()-start,...counts}:events
    } finally {
      db.prepare('UPDATE calendar_ai_usage SET ok=?,input=?,cached=?,written=?,output=? WHERE id=?')
        .run(ok,counts.input,counts.cached,counts.written,counts.output,reservation.lastInsertRowid)
    }
  }
  return {usage,models,generate}
}
