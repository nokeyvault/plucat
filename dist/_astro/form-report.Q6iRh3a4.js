import{d as o}from"./findings.DZ3VR9CI.js";const d=t=>t.filter(([,i])=>i!==""&&i!==void 0&&i!==null).map(([i,e])=>`${i}: ${typeof e=="boolean"?e?"yes":"no":e}`).join(`
`),r="!",n=t=>`${t.severity==="critical"||t.severity==="high"?r+" ":""}${o[t.severity]}: ${t.title}. ${t.fix}`,c=t=>t.formatted!==void 0&&t.formatted.trim()!==""?t.formatted:`${t.verdict.title}

${t.verdict.detail}
`,s=t=>[`${t.verdict.title} — ${t.verdict.detail}`,...t.findings.map(n)],$=t=>({ok:t.verdict.ok,findings:t.findings.filter(i=>i.severity==="critical"||i.severity==="high").length});export{s as a,c as b,$ as r,d as t};
