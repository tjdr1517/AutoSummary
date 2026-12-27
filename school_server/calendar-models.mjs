export function efforts(provider,model='') {
  const levels=['low','medium','high']
  let choices=[]
  if (provider==='openai') {
    if (/^gpt-6(?:[.-]|$)/.test(model)) choices=['none',...levels,'xhigh','max']
    else if (/^gpt-5\.[2-9]/.test(model)) choices=['none',...levels,'xhigh']
    else if (/^gpt-5\.1/.test(model)) choices=['none',...levels]
    else if (/^gpt-5(?:-|$)/.test(model)) choices=['minimal',...levels]
    else if (/^o[134]/.test(model)) choices=levels
    if (model.includes('-pro')) choices=choices.filter(level=>['high','xhigh','max'].includes(level))
    if (model.includes('chat-latest')) choices=[]
  } else if (provider==='anthropic') {
    if (/^claude-.*-(?:4-[789]|[5-9])(?:-|$)/.test(model)) choices=[...levels,'xhigh','max']
    else if (/^claude-(opus|sonnet)-4-6/.test(model)) choices=[...levels,'max']
    else if (/^claude-opus-4-5/.test(model)) choices=levels
  } else if (provider==='gemini') {
    if (/^gemini-2\.5/.test(model)) choices=levels
    else if (/^gemini-3-pro/.test(model)) choices=['low','high']
    else if (/^gemini-3/.test(model)) choices=/^gemini-3(?:\.1)?-flash|flash-lite/.test(model)?['minimal',...levels]:levels
    else if (/^gemini-(4|helium)/.test(model)) choices=[...levels,'xhigh']
  }
  return ['auto',...choices]
}

export function explicitCache(provider,model) {
  return provider==='anthropic' || (provider==='openai' && /^gpt-(?:5\.[6-9]|6)/.test(model))
}
