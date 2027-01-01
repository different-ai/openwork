export const style = `
.ow-meet { color:var(--foreground); max-width:1032px; margin:0 auto; padding:clamp(16px,4vw,48px); font-size:14px; line-height:1.5; overflow-wrap:anywhere; }
.ow-meet h1 { font-size:clamp(21px,3vw,28px); letter-spacing:-.035em; font-weight:600; line-height:1.25; }
.ow-meet h2 { font-size:16px; font-weight:600; letter-spacing:-.015em; }
.ow-meet :is(h1,h2,p) { margin:0 }
.ow-meet :is(section,aside,header,div) { min-width:0 }
.ow-meet .line { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.ow-meet .permission { display:grid; align-items:center; grid-template-columns:minmax(0,1fr) minmax(145px,28%); gap:14px; }
.ow-meet .single { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.ow-meet a { text-decoration:underline; text-underline-offset:3px; }
.ow-meet .split { justify-content:space-between }
.ow-meet .columns > [role=alert] { grid-column:1/-1; }
.ow-meet [aria-current=true] { outline:2px solid var(--ring); outline-offset:5px; border-radius:9px; }
.ow-meet.stack, .ow-meet .stack { display:grid; gap:14px; align-content:start; }
.ow-meet .pad { padding-block:18px; border-top:1px solid var(--border); }
.ow-meet .quiet { font-size:12px; color:var(--muted-foreground); }
.ow-meet .tag { padding:3px 8px; border-radius:999px; background:var(--muted); font-size:12px; }
.ow-meet .live::before { content:""; display:inline-block; vertical-align:middle; height:6px; width:6px; background:var(--foreground); margin-right:6px; border-radius:100%; }
.ow-meet .notes { white-space:pre-wrap; line-height:1.65; }
.ow-meet .reply { background:var(--muted); padding:14px; border-radius:12px; white-space:pre-wrap; }
.ow-meet :is(input,textarea,select) { min-width:0; max-width:100%; flex:1 1 12rem; border:1px solid var(--border); border-radius:9px; padding:9px 11px; color:var(--foreground); background:var(--background); font:inherit; }
.ow-meet textarea { width:100%; display:block; resize:vertical; }
.ow-meet :is(input,textarea,select):focus-visible { outline:2px solid var(--ring); outline-offset:1px }
.ow-meet .columns { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr)); gap:clamp(18px,4vw,42px); }
.ow-meet summary { cursor:pointer; font-weight:500; }
.ow-meet details[open] summary { margin-bottom:12px; }
.ow-meet [role=alert] { background:var(--muted); color:var(--foreground); border-radius:9px; padding:12px; }
`
