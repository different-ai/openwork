// Scoped to the mounted page; the rest of the OpenWork shell keeps its theme.
export const skin=`
.dr-root[data-disco-room] {
  --night:#111017; --layer:#1c1b24; --raised:#25232e; --hair:#ffffff17;
  --dim:#a7a4b6; --bright:#f8f6ff; --ink:#d0bcff; --pale:#e0d1ff;
  --mono:ui-monospace,"SFMono-Regular","SF Mono",Menlo,Consolas,monospace;
  color-scheme:dark; width:100%; height:100%; min-height:0; min-width:0;
  background:var(--night); color:var(--bright); position:relative; isolation:isolate;
  overflow:hidden; container:dr-page/size; outline:0;
  contain-intrinsic-block-size:85dvh;
  font:450 13px/1.36 -apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;
  font-variant-numeric:tabular-nums; -webkit-font-smoothing:antialiased;
  & *,& *::before,& *::after{box-sizing:border-box}
  & *{scrollbar-width:thin;scrollbar-color:#ffffff38 transparent;-webkit-app-region:no-drag}
  & h1,& h2,& h3,& p,& form,& pre,& nav{margin:0;padding:0}
  & code,& pre{font-family:var(--mono)}
  & b,& strong{font-weight:600}
  & svg{display:block;flex:none}
  & input,& select,& textarea,& button{
    font:inherit;letter-spacing:inherit;color:inherit;box-shadow:none;outline:none;
    min-width:0;min-height:0;line-height:inherit;margin:0;border:0;background:transparent;
    text-transform:none; padding:0;border-radius:0;
  }
  & input,& textarea {user-select:text;-webkit-user-select:text;caret-color:var(--pale)}
  & input[hidden]{display:none}
  & button{
    display:inline-flex;align-items:center;justify-content:center;gap:7px;
    font-weight:520;white-space:nowrap;cursor:pointer;user-select:none;-webkit-user-select:none;
    -webkit-tap-highlight-color:transparent;touch-action:manipulation;
    transition:background-color .14s,color .14s,opacity .14s,box-shadow .14s,transform .14s;
  }
  & button:disabled,& input:disabled {cursor:default;opacity:.38}
  & button:active:not(:disabled){transform:scale(.975)}
  & button:focus-visible,& input:focus-visible,& textarea:focus-visible,& select:focus-visible{outline:2px solid #e3d4ff;outline-offset:2px}
  & .dr-layout{
    --gutter:clamp(14px,1.85cqw,32px);
    height:100%;width:100%;min-width:0;display:flex;flex-direction:column;
    overflow:auto;overscroll-behavior:contain;position:relative;
    background:linear-gradient(180deg,#15141c 0%,#100f16 60%,#14131a 100%);
  }
  & .dr-flex,& .dr-tools,& .dr-brand,& .dr-transport,& .dr-top,& .dr-tempo,& .dr-row,& .dr-stage-top,& .dr-stage-bottom,& .dr-input-modes,& .dr-control,& .dr-command,& .dr-cap-info,& .dr-capturing,& .dr-strip-level,& .dr-lane-name,& .dr-seq-tools,& .dr-seq-bottom,& .dr-code-actions,& .dr-panel-title,& .dr-range,& .dr-check{display:flex;align-items:center;gap:8px;min-width:0}
  & .dr-wrap{flex-wrap:wrap}
  & .dr-divider{height:18px;width:1px;background:var(--hair);flex:none;margin-inline:5px}
  & .dr-top{flex:none;display:grid;grid-template-columns:1fr auto 1fr;padding:0 var(--gutter);height:clamp(58px,8.35cqh,78px)}
  & .dr-brand{gap:9px}
  & .dr-brand h1{font-weight:635;letter-spacing:-.58px;font-size:18px;line-height:1.18;white-space:nowrap;color:#fbf9ff}
  & .dr-brand .dr-icon{color:#918d9f;margin-left:-6px}
  & .dr-icon{width:32px;height:32px;flex:none;border-radius:9px;color:#c0bdcc}
  & .dr-icon:hover:enabled,& .dr-style:hover:enabled,& .dr-row nav button:hover:enabled,& .dr-tempo button:hover:enabled{color:white;background:#ffffff0e}
  & .dr-icon.dr-active{background:#ffffff16;color:var(--ink)}
  & .dr-transport{justify-content:center;gap:11px}
  & .dr-play{width:39px;height:39px;color:#1a122a;border-radius:50%;background:var(--pale);box-shadow:0 1px 1px #fff7 inset,0 2px 13px #a572ff18;flex:none}
  & .dr-play:hover:enabled{background:#eee6ff;box-shadow:0 0 20px #b68cff3d}
  & .dr-position{min-width:45px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:4px;padding:0 4px}
  & .dr-beats{display:flex;gap:3px}
  & .dr-beats i{width:7px;height:4px;background:#4a4858;border-radius:1.5px}
  & .dr-beats .now{background:#efd6fc;box-shadow:0 0 7px #d4b6ff70}
  & .dr-position span{font:540 13px/1 var(--mono);letter-spacing:1px}
  & .dr-position em{font-style:normal;color:#9792a9;margin-inline:1px}
  & .dr-tempo{gap:3px}
  & .dr-tempo button{width:26px;height:30px;color:#bcb8cd;border-radius:8px}
  & .dr-tempo label{display:flex;align-items:baseline;gap:3px}
  & .dr-tempo input{font-weight:580;font-size:15px;text-align:center;width:30px;height:26px;letter-spacing:-.25px;border-radius:4px;cursor:text}
  & .dr-tempo span{font-size:10px;letter-spacing:.25px;color:var(--dim);font-weight:550}
  & .dr-tools{justify-content:flex-end;gap:2px}
  & .dr-soft,& .dr-bright{border-radius:10px;min-height:34px;font-size:13px;line-height:1.25;padding:8px 13px;flex:none}
  & .dr-soft{background:#ffffff0b;color:#f6f4fb;box-shadow:inset 0 0 0 1px #ffffff18}
  & .dr-soft:hover:enabled{background:#ffffff17}
  & .dr-bright{color:#221734;background:var(--pale);font-weight:600}
  & .dr-bright:hover:enabled{background:#f0e7ff}
  & .dr-export{margin-inline:9px 5px}
  & .dr-recording{gap:6px;color:#ffa49a;font:550 12px/1.4 var(--mono);border-radius:12px;background:#411f2cf2;padding:8px 10px}
  & .dr-recording i,& .dr-rec-light{display:block;width:8px;height:8px;border-radius:50%;background:#ff8078;box-shadow:0 0 9px #ff786e78;flex:none}
  & .dr-stage{
    min-height:clamp(224px,29cqh,325px);flex:1 0 0;isolation:isolate;position:relative;
    border-radius:19px;overflow:hidden;margin:0 var(--gutter);background:radial-gradient(ellipse,#693573,#271540);
    contain:paint;container:dr-projection/size;
  }
  & .dr-stage canvas{position:absolute;inset:0;display:block;width:100%;height:100%;z-index:-2}
  & .dr-stage:after{
    content:"";position:absolute;inset:0;pointer-events:none;z-index:-1;border-radius:inherit;
    background:linear-gradient(0deg,#100921a6 0,transparent min(38%,153px)),radial-gradient(ellipse at 3% 100%,#140b29a8,transparent 42%);
    box-shadow:inset 0 0 0 1px #fff1;
  }
  & .dr-stage-top,& .dr-stage-bottom{position:absolute;left:0;right:0;justify-content:space-between;padding:clamp(14px,1.65cqw,26px);pointer-events:none}
  & .dr-stage-top{top:0}
  & .dr-stage-top button,& .dr-stage-bottom button{pointer-events:auto}
  & .dr-glass,& .dr-chord-strip{
    background:#21153287;box-shadow:0 0 0 1px #ffffff30 inset,0 1px 5px #1d082529;backdrop-filter:blur(18px) saturate(1.18);
    color:#fff;border-radius:30px;
  }
  & .dr-glass:hover:enabled,& .dr-chord-strip:hover{background:#312048b5;box-shadow:0 0 0 1px #ffffff52 inset}
  & .dr-round{width:35px;height:35px}
  & .dr-demo{min-height:35px;padding-inline:14px;font-size:12.5px;font-weight:550;gap:8px}
  & .dr-touring{color:#251537;background:#ffe6fae8}
  & .dr-touring:hover:enabled{background:white}
  & .dr-mic-stop{background:#38172dbf;gap:10px}
  & .dr-note-view[aria-pressed=true]{background:#f1dffded;color:#271939}
  & .dr-note-view[aria-pressed=true]:hover{background:white;color:#261434}
  & .dr-log{
    position:absolute;top:72px;left:clamp(14px,1.65cqw,26px);width:280px;max-width:41%;
    padding:12px 15px 14px;background:#180f2a99;box-shadow:inset 0 0 0 1px #ffffff1a;
    border-radius:14px;backdrop-filter:blur(19px);pointer-events:none;
    display:flex;flex-direction:column;gap:4px;transition:top .36s;
    font:460 11.5px/1.25 var(--mono);color:#fff7fc;
  }
  & .dr-log-heading,& .dr-log-line{display:flex;gap:13px;align-items:center;white-space:nowrap}
  & .dr-log-heading{gap:7px;margin:1px 0 6px;font:540 12px/1.2 -apple-system,BlinkMacSystemFont,"Inter",sans-serif}
  & .dr-log-heading i{height:6px;width:6px;border-radius:50%;background:#85f7d5;box-shadow:0 0 8px #64efcc88}
  & .dr-log-heading span{color:#ded7e6;font:450 11px var(--mono);margin-left:auto}
  & .dr-log-line span{color:#ebdff1}
  & .dr-log-line code{text-overflow:ellipsis;overflow:hidden}
  & .dr-log-line b{font-weight:540}
  &.dr-theater.dr-hidden .dr-log{top:26px}
  & .dr-count{
    position:absolute;top:45%;left:50%;transform:translate(-50%,-50%);display:grid;justify-items:center;gap:4px;
    padding:13px 22px 16px;min-width:135px;background:#201435ba;backdrop-filter:blur(25px);
    border-radius:22px;box-shadow:inset 0 0 0 1px #fffcff40,0 9px 50px #1d0c3f21;
  }
  & .dr-count strong{font-size:clamp(46px,6.5cqw,82px);line-height:1;font-weight:520;letter-spacing:-.04em}
  & .dr-count span{color:#ffe6fc;white-space:nowrap;font-size:12px}
  & .dr-trace{display:flex;flex:1;align-items:center;gap:12px;min-width:0;max-width:700px;border-radius:15px;padding:11px 16px;background:#1d1138b8;backdrop-filter:blur(18px);box-shadow:inset 0 0 0 1px #ffffff28}
  & .dr-trace>span{align-items:center;display:grid;grid-template-columns:9px auto;gap:3px 7px;font-size:12px;min-width:78px}
  & .dr-trace>span b{grid-column:2;font:500 12px var(--mono);color:#ffdef9}
  & .dr-trace svg{min-width:0;flex:1;height:44px;overflow:hidden}
  & .dr-stage-bottom{bottom:0;gap:16px;align-items:flex-end;padding:clamp(19px,2.05cqw,32px)}
  & .dr-message-body{min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:6px;color:white;text-shadow:0 1px 4px #150e27a0}
  & .dr-cue-title{font-size:clamp(21px,2.15cqw,33px);font-weight:580;letter-spacing:-.038em;line-height:1.18;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  & .dr-message .dr-cue-title{font-size:clamp(19px,2.1cqw,30px);font-weight:550}
  & .dr-cue-code{max-width:100%;justify-content:flex-start;border-radius:4px}
  & .dr-cue-code code{font:450 clamp(11px,1.08cqw,14px)/1.4 var(--mono);color:#efe1ffeb;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;text-align:left;letter-spacing:-.18px}
  & .dr-cue-code:hover code{color:white;text-decoration:underline;text-underline-offset:3px}
  & .dr-wait{font-size:11px;color:#fff;border-radius:5px;line-height:1;background:#39245293;padding:5px 8px}
  & .dr-example{display:flex;align-items:center;max-width:100%;gap:8px;padding:6px 12px;margin-bottom:3px;border:1px solid #ffffff27;border-radius:20px;background:#230f35ae;backdrop-filter:blur(14px);font:500 12.5px/1.25 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;white-space:nowrap;color:#fde1ee}
  & .dr-example em{padding-left:10px;border-left:1px solid #ffffff4a;color:#fff;font-style:normal;overflow:hidden;text-overflow:ellipsis}
  & .dr-speaker-A{color:#96f5dc}
  & .dr-speaker-B{color:#ffc4e5}
  & .dr-chord-strip{flex:none;padding:5px;gap:3px;border-radius:14px;background:#1d123a84}
  & .dr-chord-strip span{
    padding:9px 10px;min-width:48px;border-radius:10px;color:#f9f2ffcc;line-height:1.12;
    font-size:13px;letter-spacing:-.1px;transition:background .125s,color .125s;
  }
  & .dr-chord-strip .dr-lit{background:#f8efff;color:#3a2453;box-shadow:0 1px 6px #27173f40;font-weight:630}
  & .dr-tour-progress{position:absolute;bottom:0;left:0;height:3px;pointer-events:none;background:linear-gradient(90deg,#fbb2ae,#faf3d4,#c0f2fb)}
  & .dr-control{
    --pad-y:clamp(12px,2.5cqh,27px);position:relative;flex:none;align-self:center;
    padding:var(--pad-y) 0 calc(var(--pad-y) - 4px);width:min(900px,100% - 2 * var(--gutter));
    justify-content:center;gap:10px;z-index:2;
  }
  & .dr-command,& .dr-capturing{
    min-width:0;flex:1 1 auto;height:55px;overflow:hidden;gap:8px;position:relative;
    padding:6px 7px 6px 8px;border-radius:18px;
    background:linear-gradient(102deg,#25232f,#1e1d27) padding-box,linear-gradient(118deg,#c9abff80,#a6a0d130 54%,#f6abce43) border-box;
    border:1px solid transparent;box-shadow:0 3px 12px #06040d30;
  }
  & .dr-command:focus-within{box-shadow:0 0 0 2px #b599ff30,0 4px 18px #07050b57;border-color:#c2a5f9aa}
  & .dr-talk{height:39px;flex:none;padding:0 14px;border-radius:12px;color:#201330;background:var(--pale);font-weight:620;letter-spacing:-.12px}
  & .dr-talk:hover{background:#f1eaff}
  & .dr-command form{display:flex;flex:1;align-items:center;gap:5px;min-width:0}
  & .dr-command input{height:41px;flex:1 1 16px;font-weight:420;letter-spacing:-.05px;font-size:14px;margin-left:7px}
  & .dr-command input:focus-visible{outline:none}
  & input::placeholder,& textarea::placeholder{opacity:1;color:#b2aec2}
  & .dr-command .dr-ai{color:#cbbae7}
  & .dr-enter{height:35px;width:35px;border-radius:11px;background:#ffffff0c;color:#ded9ec;box-shadow:0 0 0 1px #fff1 inset;flex:none}
  & .dr-enter:hover{background:#ffffff1c;color:white}
  & .dr-enter[aria-label="Apply direction"]{background:var(--pale);color:#241931}
  & .dr-input-modes{gap:8px;flex:none}
  & .dr-mode{height:53px;font-size:13px;background:#201f29;color:#f1eefa;border:1px solid var(--hair);border-radius:16px;min-width:94px;padding:0 17px}
  & .dr-mode svg{color:#83e0d3}
  & .dr-mode:last-child svg{color:#ffacca}
  & .dr-mode:hover{background:#2a2936;border-color:#ffffff38}
  & .dr-status{
    position:absolute;left:50%;bottom:calc(100% + 6px);width:max-content;max-width:100%;transform:translateX(-50%);
    display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px;
    color:#f5efff;background:#241e35f5;box-shadow:0 3px 24px #13092355,0 0 0 1px #ffffff28;
    padding:7px 9px 7px 15px;border-radius:14px;font-size:13px;line-height:1.4;
  }
  & .dr-status.is-alert{background:#322232fc;color:#ffe4ea}
  & .dr-status span{max-width:min(430px,100%);overflow-wrap:anywhere}
  & .dr-status button:not(.dr-icon){padding:6px 10px;border-radius:8px;background:#ffffff12;color:white}
  & .dr-status button:hover{background:#ffffff21}
  & .dr-status .dr-icon{width:26px;height:26px}
  & .dr-capturing{padding-inline:19px 9px;gap:14px}
  & .dr-cap-info{flex:1;flex-direction:column;gap:2px;align-items:flex-start}
  & .dr-cap-info b,& .dr-cap-info small{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  & .dr-cap-info small{font-size:12px;color:var(--dim)}
  & .dr-cap-fill{position:absolute;inset:0 auto 0 0;background:linear-gradient(95deg,#e883aa11,#c9acff1c);pointer-events:none}
  & .dr-meter{display:flex;gap:3px;align-items:center;margin-right:6px}
  & .dr-meter i{display:block;width:3px;border-radius:3px;background:#d8baf8;transition:height .055s}
  & .dr-deck{flex:none;margin:0 var(--gutter);padding:0 0 var(--gutter)}
  & .dr-deck.dr-locked{opacity:.56;pointer-events:none}
  & .dr-row{min-height:48px;justify-content:space-between;margin-bottom:7px}
  & .dr-row nav{display:flex;gap:3px}
  & .dr-row nav button,& .dr-style{height:32px;padding:0 12px;border-radius:9px;color:#b7b3c6;font-size:13px}
  & .dr-row nav button.selected{color:#faf8ff;box-shadow:inset 0 0 0 1px #ffffff0d;background:#ffffff10}
  & .dr-style{color:#e5e1f0;gap:9px;padding:0 10px}
  & .dr-deck-actions{gap:3px}
  & .dr-master{width:116px;margin-right:10px}
  & input[type=range]{appearance:none;flex:1;width:100%;height:18px;cursor:pointer;touch-action:pan-y}
  & input[type=range]::-webkit-slider-runnable-track{background:linear-gradient(to right,var(--ink) var(--fill),#ffffff21 var(--fill));height:3px;border-radius:6px}
  & input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;border-radius:50%;background:var(--ink);margin-top:-3.5px;box-shadow:0 1px 2px #0007;transition:transform .16s}
  & input[type=range]:hover::-webkit-slider-thumb{transform:scale(1.2)}
  & input[type=range]::-moz-range-track{height:3px;background:#fff2}
  & input[type=range]::-moz-range-progress{background:var(--ink);height:3px}
  & input[type=range]::-moz-range-thumb{width:10px;height:10px;border-radius:100%;background:var(--ink);border:0}
  & .dr-mixer{display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:clamp(5px,.65cqw,11px)}
  & .dr-strip{
    min-width:0;position:relative;border-radius:13px;overflow:hidden;
    background:#1c1b23;border:1px solid #ffffff10;display:flex;flex-direction:column;justify-content:space-between;
    transition:border-color .16s,background-color .16s;height:clamp(104px,14.5cqh,145px);
  }
  & .dr-strip.is-on{
    background:linear-gradient(160deg,color-mix(in srgb,var(--ink) 8%,#1b1a22) 0%,#1e1d25 70%);
    border-color:color-mix(in srgb,var(--ink) 15%,#191820);
  }
  & .dr-strip.is-on:hover{border-color:color-mix(in srgb,var(--ink) 46%,#191820)}
  & .dr-strip:hover{border-color:#ffffff38}
  & .dr-track{min-height:0;flex:1;width:100%;gap:0;flex-direction:column;justify-content:space-between;padding:12px clamp(7px,.92cqw,16px) 5px;align-items:stretch}
  & .dr-track:focus-visible{outline-offset:-2px;border-radius:12px}
  & .dr-lane-name{width:100%;gap:clamp(4px,.46cqw,8px);font-size:clamp(11px,1.1cqw,13px);font-weight:560;letter-spacing:-.1px;color:#b7b3c4}
  & .dr-lane-name span{overflow:hidden;text-overflow:ellipsis;text-align:left}
  & .dr-lane-name i{flex:none;margin-left:auto;background:#ffffff26;width:6px;height:6px;border-radius:100%}
  & .is-on .dr-lane-name{color:#f3f0f9}
  & .is-on .dr-lane-name svg,& .is-on .dr-preview{color:var(--ink)}
  & .is-on .dr-lane-name i{background:var(--ink);opacity:.82}
  & .dr-hit .dr-lane-name i{opacity:1;box-shadow:0 0 10px var(--ink)}
  & .dr-preview{display:block;width:100%;height:clamp(24px,4.75cqh,44px);margin:auto;color:#6f6a7e}
  & .dr-empty{margin:auto;display:flex;align-items:center;justify-content:center;gap:4px;font-size:12px;color:#c4bfd2}
  & .dr-strip-level{margin:0 6px 6px clamp(8px,.92cqw,16px);gap:6px;height:23px}
  & .dr-strip-level button{height:24px;color:#a49fb4;flex:none;border-radius:6px;padding:0 4px}
  & .dr-strip-level button:hover{background:#ffffff12;color:white}
  & .dr-strip:last-child .dr-strip-level button:only-child{width:100%;font-size:11px}
  & .dr-strip:not(.is-on) input[type=range]{--ink:#706c7b}
  & .dr-strip-level input[type=range]::-webkit-slider-thumb{width:8px;height:8px;margin-top:-2.5px}
  & .dr-seq,& .dr-code-view{display:flex;flex-direction:column;gap:10px;padding:2px 1px 0}
  & .dr-seq-tools,& .dr-seq-bottom,& .dr-code-actions{justify-content:space-between;gap:11px}
  & .dr-seq-tools .dr-flex{gap:3px}
  & .dr-seq-tools button,& .dr-seq-bottom button,& .dr-code-actions button:not(.dr-bright){min-height:27px;padding:4px 9px;border-radius:7px;font-size:12px;color:#c4bfd5}
  & .dr-seq-tools button:hover,& .dr-seq-bottom button:hover,& .dr-code-actions button:not(.dr-bright):hover{background:#fff1;color:white}
  & .dr-seq-tools button.dr-on{background:#cdb5ff24;color:#e1d1ff}
  & .dr-caption,& .dr-hint,& .dr-seq-bottom span,& .dr-code-actions span{font-size:12px;color:var(--dim);margin-right:5px}
  & .dr-note b{font:500 12px var(--mono);min-width:28px;text-align:center}
  & .dr-note label{display:flex;gap:8px;align-items:center;margin-left:8px}
  & .dr-note label[title]{width:95px;margin-right:9px}
  & .dr-note label svg,& .dr-note b{color:var(--ink)}
  & .dr-note select{background:var(--raised);padding:4px;border-radius:6px}
  & .dr-seq-body{display:grid;gap:4px}
  & .dr-seq-row{display:grid;align-items:stretch;grid-template-columns:76px 23px repeat(16,minmax(0,1fr));height:clamp(21px,3.05cqh,33px);gap:4px}
  & .dr-row-name{justify-content:flex-start;color:var(--ink);font-size:12px;border-radius:4px}
  & .dr-row-name.dr-chosen{text-decoration:underline;text-underline-offset:3px}
  & .dr-dot i{width:8px;height:8px;border-radius:100%;background:var(--ink)}
  & .dr-cell{border-radius:5px;background:#292732;color:#181420;font-size:10px;margin:0;max-height:100%;overflow:hidden;font-family:var(--mono);font-weight:650}
  & .dr-cell.dr-division{background:#373342}
  & .dr-cell.accent{background:var(--ink)}
  & .dr-cell.soft{background:color-mix(in srgb,var(--ink) 55%,#1d1c24)}
  & .dr-seq-row.dr-off .dr-cell,& .dr-seq-row.dr-off .dr-dot,& .dr-seq-row.dr-off .dr-row-name{opacity:.38}
  & .dr-cell.dr-selected{box-shadow:inset 0 0 0 2px #fff}
  & .dr-cell.dr-now{box-shadow:inset 0 0 0 1.5px white}
  & .dr-cell:hover{outline:1px solid var(--ink);outline-offset:0;opacity:1}
  & .dr-seq-bottom span,& .dr-code-actions span{margin-right:auto}
  & .dr-editor{display:flex;position:relative;min-width:0;background:#191821;border-radius:11px;border:1px solid var(--hair);height:clamp(150px,29cqh,330px)}
  & .dr-editor:focus-within{border-color:#bca4ef78}
  & .dr-editor>div,& .dr-editor textarea{font:460 12.5px/1.76 var(--mono);text-align:left;color:#ded2fc;padding:12px 15px;white-space:pre;overflow:auto;resize:none}
  & .dr-editor textarea{min-width:0;flex:1;outline:none}
  & .dr-editor>div{overflow:hidden;flex:none;color:#837b99;background:#0002;border-right:1px solid var(--hair);text-align:right;user-select:none}
  & .dr-editor>div span{display:block}
  & .dr-code-actions{min-height:34px}
  & .dr-empty-song{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px;padding:21px 22px;min-height:110px;border-radius:15px;background:#1e1c27;border:1px solid #ffffff12}
  & .dr-empty-song h3{font-size:16px;font-weight:580;letter-spacing:-.3px}
  & .dr-empty-song p{max-width:470px;font-size:13px;color:#b6b0c7;line-height:1.5;margin-top:5px}
  & .dr-arranger{display:flex;flex-direction:column;gap:10px;padding:3px 0}
  & .dr-arranger .dr-soft,& .dr-arranger .dr-bright{font-size:12px;min-height:31px;padding:6px 11px}
  & .dr-song-heading>span{font:500 12px var(--mono);color:#d9c9fa;margin:0 4px}
  & .dr-song-heading>.dr-song-hint{font:inherit;color:var(--dim);padding-inline:9px}
  & .dr-song-heading button:last-child{margin-left:auto}
  & .dr-rail{display:flex;gap:7px;overflow-x:auto;position:relative;padding:2px;overscroll-behavior-x:contain;scrollbar-gutter:stable}
  & .dr-rail button{display:flex;flex-direction:column;flex:1 0 130px;min-width:130px;max-width:260px;gap:10px;padding:10px 12px 12px;text-align:left;background:#1c1b24;border-radius:11px;border:1px solid var(--hair)}
  & .dr-rail button:focus-visible{outline-offset:-1px}
  & .dr-rail button[aria-disabled=true]{cursor:default}
  & .dr-rail button:hover{background:#272431}
  & .dr-rail .dr-selected-part{border-color:#ceaff5ad;background:#31283d;box-shadow:inset 0 0 0 1px #ceaff533}
  & .dr-rail button div{display:flex;width:100%;align-items:baseline;gap:9px;justify-content:space-between}
  & .dr-rail button b{font-size:12px;min-width:0;overflow:hidden;text-overflow:ellipsis}
  & .dr-rail button span{font:450 10.5px var(--mono);color:#b8b2c9}
  & .dr-rail button svg{width:100%;height:40px;overflow:hidden}
  & .dr-section-tools{gap:4px}
  & .dr-section-tools input,& .dr-section-tools select{color:#e8dffb;background:#23212d;border:1px solid #ffffff14;height:31px;border-radius:9px;font-size:12px;padding:4px 9px}
  & .dr-section-tools input{width:134px}
  & .dr-section-tools select{margin-right:6px}
  & .dr-section-tools .dr-icon:last-child{margin-left:auto}
  & .dr-shade{position:absolute;inset:0;z-index:8;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);place-items:center;background:#08060eb3;backdrop-filter:blur(8px);padding:14px;animation:dr-arrive .15s ease-out}
  & .dr-panel{width:min(450px,100%);background:#1d1b25;display:flex;flex-direction:column;border-radius:21px;max-height:100%;max-width:100%;min-height:0;min-width:0;box-shadow:0 22px 100px #0007,0 0 0 1px #ffffff26;outline:none;overflow:hidden;position:relative}
  & .dr-panel-title{height:61px;flex:none;padding:0 14px 0 22px;border-bottom:1px solid var(--hair);justify-content:space-between}
  & .dr-panel-title .dr-mic-stop{margin-left:auto;font-size:12px;min-height:30px;padding:6px 10px;gap:6px}
  & .dr-panel h2{font-size:18px;letter-spacing:-.4px;font-weight:610}
  & .dr-panel h3{font-weight:580;font-size:14px}
  & .dr-panel-body{padding:20px 22px 23px;overflow:auto;overscroll-behavior:contain;min-height:0}
  & .dr-panel-body> * + *{margin-top:17px}
  & .dr-panel-body .dr-track-detail> * + *{margin-top:16px}
  & .dr-synth{border-top:1px solid var(--hair);border-bottom:1px solid var(--hair);padding:14px 0 10px}
  & .dr-synth .dr-flex{justify-content:space-between;margin-bottom:6px}
  & .dr-synth .dr-range span{min-width:89px}
  & .dr-synth .dr-octaves{margin-top:8px}
  & .dr-octaves button{flex:1;min-width:0;padding:7px;font-size:12px}
  & .dr-link{font-size:12px;color:var(--ink);border-radius:7px;padding:4px 7px;font-weight:500}
  & .dr-link:hover{background:#ffffff0e}
  & .dr-offset{justify-content:space-between}
  & .dr-menu{display:flex;flex-direction:column;gap:3px;margin-inline:-8px}
  & .dr-menu-item{justify-content:flex-start;width:100%;text-align:left;white-space:normal;gap:14px;padding:12px 10px;border-radius:12px;font-weight:400}
  & .dr-menu-item>svg:first-child{color:#d6c1ff}
  & .dr-menu-item>span{display:flex;gap:4px;flex-direction:column;flex:1;align-items:flex-start;min-width:0}
  & .dr-menu-item>span>b{font-size:14px;font-weight:550;color:#f8f5ff}
  & .dr-menu-item>span>small{font-size:12.5px;line-height:1.45;color:#b1adbf}
  & .dr-menu-item>svg:last-child{color:#928ca3}
  & .dr-menu-item:hover{background:#fff1}
  & .dr-body{color:#bdb8cb;font-size:13.5px;line-height:1.55;letter-spacing:.015px}
  & .dr-field{display:flex;flex-direction:column;gap:6px;font-size:12.5px;color:#c4bfd3;min-width:0}
  & .dr-field select,& .dr-field input,& .dr-question{border-radius:9px;border:1px solid #ffffff1c;background:#14131a;color:#f4f0fc;font-size:14px;height:37px;padding:0 11px;min-width:0;flex:auto;width:100%}
  & .dr-question{line-height:1.5;height:125px;padding:12px;resize:vertical}
  & .dr-fields{display:grid;grid-template-columns:1fr 1fr;gap:16px 12px}
  & .dr-separate{border-top:1px solid var(--hair);padding-top:15px}
  & .dr-chord-entry input{font-family:var(--mono);font-size:13px}
  & .dr-check{cursor:pointer;gap:10px;color:#d0cbde}
  & .dr-check input{flex:none;width:16px;height:16px;accent-color:var(--pale)}
  & .dr-range{min-height:34px;gap:13px}
  & .dr-range span{min-width:74px;color:#d9d5e4}
  & .dr-range output{width:40px;text-align:right;color:#b8b1c9;font:12px var(--mono)}
  & .dr-bad{color:#ffaeab!important;overflow-wrap:anywhere}
  & .dr-patch{max-height:210px;overflow:auto;background:#121019;padding:14px;border-radius:10px;color:#d8c5ff;font-size:12px;line-height:1.55}
  & .dr-chips{display:flex;flex-wrap:wrap;gap:7px}
  & .dr-panel:has(.dr-command-filter){height:min(724px,100%)}
  & .dr-panel-body:has(.dr-command-filter){flex:1;scroll-padding-top:74px;padding-top:0}
  & .dr-command-group .dr-chips{margin-top:11px}
  & .dr-command-filter{position:sticky;top:0;z-index:1;display:flex;flex-direction:row;align-items:center;padding:15px 0 12px;background:#1d1b25;box-shadow:0 7px 7px -7px #0009}
  & .dr-command-filter+*{margin-top:8px}
  & .dr-command-filter input:not(:placeholder-shown){padding-right:55px}
  & .dr-command-filter input::-webkit-search-cancel-button{appearance:none}
  & .dr-command-filter .dr-link{position:absolute;right:6px}
  & .dr-chips button{border-radius:999px;white-space:normal;text-align:left;font-size:12px;padding:7px 12px;background:#ffffff09;border:1px solid #ffffff19;color:#e1dced}
  & .dr-chips button:focus-visible{scroll-margin-top:6px}
  & .dr-chips button:hover{background:#c1a5ff21;border-color:#d6b7ff66;color:#f2eafd}
  & .dr-presets{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  & .dr-presets button{align-items:stretch;flex-direction:column;text-align:left;gap:6px;padding:14px;border-radius:13px;background:#ffffff08;border:1px solid #ffffff12}
  & .dr-presets button:hover{background:#ffffff12;border-color:#ffffff2e}
  & .dr-presets button span{font-size:14px;font-weight:590;display:flex;justify-content:space-between}
  & .dr-presets button small{color:#bfb9d1;font-weight:400;font-size:12px}
  & .dr-presets button div{display:flex;gap:3px;height:12px;width:100%;margin-top:5px}
  & .dr-presets i{background:#ffffff13;flex:1;border-radius:2px;min-width:2px}
  & .dr-presets i.on{background:#81ddd1}
  &.dr-theater{height:100%;width:100%;background:#090913}
  &.dr-theater .dr-stage{position:absolute;inset:0;border-radius:0;margin:0;min-height:0}
  &.dr-theater .dr-layout{padding:0;height:100%;overflow:hidden}
  &.dr-theater .dr-top,&.dr-theater .dr-deck{display:none}
  &.dr-theater .dr-control{position:absolute;bottom:19px;left:50%;transform:translateX(-50%);padding:0;border-radius:22px;background:#13111cd6;backdrop-filter:blur(20px);padding:9px 12px;box-shadow:0 4px 30px #09071140;width:min(850px,100% - 30px)}
  &.dr-theater .dr-stage-bottom{bottom:100px}
  &.dr-theater .dr-stage-top,&.dr-theater .dr-stage-bottom,&.dr-theater .dr-control,&.dr-theater .dr-stage::after{transition:opacity .36s}
  &.dr-theater.dr-hidden .dr-stage-top,&.dr-theater.dr-hidden .dr-stage-bottom,&.dr-theater.dr-hidden .dr-control,&.dr-theater.dr-hidden .dr-stage::after{opacity:0;pointer-events:none}
  &.dr-theater.dr-hidden.dr-is-demo .dr-stage-bottom,&.dr-theater.dr-hidden.dr-is-demo .dr-stage::after{opacity:1}
  &.dr-theater.dr-hidden.dr-is-demo .dr-stage-bottom{bottom:10px}
  &.dr-theater .dr-stage-bottom{transition:opacity .36s,bottom .36s}
  &.dr-theater.dr-hidden .dr-stage button{pointer-events:none}
  &.dr-theater.dr-hidden .dr-stage{cursor:none}
}
@container dr-projection (max-height:355px){
  .dr-root[data-disco-room] {
    & .dr-log{top:60px;padding:10px 12px;gap:3px;left:15px}
    & .dr-log .dr-log-line:nth-last-child(n+4){display:none}
    & .dr-log-heading{margin:0 0 3px}
  }
}
@container dr-projection (max-width:635px){
  .dr-root[data-disco-room] {
    & .dr-log{top:54px;left:12px;width:203px;max-width:70%;font-size:10.5px;padding:10px;border-radius:10px;gap:3px}
    & .dr-log .dr-log-line:nth-last-child(n+4){display:none}
    & .dr-log-line{gap:7px}
    & .dr-log-heading{font-size:11px;margin:0 0 3px}
  }
}
@container dr-projection ((max-width:640px) and (max-height:280px)) or (max-height:246px){
  .dr-root[data-disco-room] {
    & .dr-log{top:50px;padding:6px 8px;gap:2px}
    & .dr-log .dr-log-heading,& .dr-log .dr-log-line:nth-last-child(n+3){display:none}
    & .dr-log ~ .dr-stage-bottom .dr-wait{display:none}
    & .dr-example{margin:0;font-size:11px;padding:3px 8px;gap:5px}
    & .dr-example svg{height:13px;width:13px}
    & .dr-log ~ .dr-stage-bottom .dr-example{border:0;padding:2px 7px;font-size:10.5px}
  }
}
@container dr-projection (max-height:395px){
  .dr-root[data-disco-room].dr-theater:not(.dr-hidden) .dr-log{top:58px;padding:6px 9px;gap:2px}
  .dr-root[data-disco-room].dr-theater:not(.dr-hidden) .dr-log :is(.dr-log-heading,.dr-log-line:nth-last-child(n+3)){display:none}
  .dr-root[data-disco-room].dr-theater:not(.dr-hidden) .dr-stage-bottom{bottom:86px;padding:10px 17px}
  .dr-root[data-disco-room].dr-theater:not(.dr-hidden) .dr-control{bottom:7px;padding:6px}
  .dr-root[data-disco-room].dr-theater .dr-wait{display:none}
}
@container dr-projection (max-height:290px){
  .dr-root[data-disco-room].dr-theater:not(.dr-hidden) .dr-stage:has(.dr-log) .dr-stage-bottom .dr-chord-strip{display:none}
}
@container dr-projection (max-height:250px){
  .dr-root[data-disco-room].dr-theater:not(.dr-hidden) .dr-stage:has(.dr-log) .dr-stage-bottom{display:none}
}
@container dr-projection (max-width:416px){
  .dr-root[data-disco-room] {
    & .dr-hands span{display:none}
    & .dr-hands{width:32px;padding:0}
    & .dr-stage-top .dr-flex{gap:5px}
    & .dr-stage-top:has(.dr-recording) .dr-hands,& .dr-stage-top:has(.dr-recording) .dr-note-view{display:none}
  }
}
@keyframes dr-arrive{from{opacity:0}to{opacity:1}}
@container dr-page (max-width:1040px){
  .dr-root[data-disco-room] {
    & .dr-strip-level{margin-inline:8px 5px;gap:3px}
    & .dr-lane-name svg{width:14px;height:14px}
    & .dr-track{padding-inline:7px}
    & .dr-empty,& .dr-strip:last-child .dr-strip-level button:only-child{font-size:11px}
    & .dr-export{margin-inline:6px 0}
    & .dr-top{gap:5px}
    & .dr-tools:has(.dr-recording) .dr-redo{display:none}
    & .dr-transport{gap:8px}
  }
}
@container dr-page (max-width:935px){
  .dr-root[data-disco-room] {
    & .dr-lane-name i{display:none}
    & .dr-tempo{gap:0}
    & .dr-transport{gap:5px}
    & .dr-brand{gap:7px}
    & .dr-brand h1{font-size:17px}
    & .dr-tools:has(.dr-recording) .dr-export span{display:none}
    & .dr-master{width:95px;margin-right:6px}
    & .dr-tools:has(.dr-recording) .dr-icon:not(.dr-close-page){display:none}
    & .dr-strip{height:108px}
    & .dr-track{padding-inline:6px}
    & .dr-mode{min-width:80px;padding:0 14px}
    & .dr-strip-level{margin-inline:7px 4px}
  }
}
@container dr-page (max-width:790px){
  .dr-root[data-disco-room] {
    & .dr-export span,& .dr-tempo span,& .dr-master,& .dr-master+.dr-divider{display:none}
    & .dr-brand .dr-icon{margin-left:-8px}
    & .dr-export{width:34px;padding:0;margin-inline:3px}
    & .dr-brand h1{font-size:16px}
    & .dr-mixer{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
    & .dr-strip{height:64px;border-radius:11px}
    & .dr-track{padding:8px 10px 0;align-items:center;gap:7px;flex-direction:row}
    & .dr-lane-name{width:auto;flex:none;font-size:12px;gap:6px}
    & .dr-lane-name i{display:none}
    & .dr-preview{height:24px;flex:1;min-width:0;max-width:110px;margin:0}
    & .dr-strip-level{margin:1px 6px 5px 11px;height:23px;gap:9px}
    & .dr-strip .dr-strip-level button{min-width:26px}
    & .dr-strip .dr-strip-level button svg{width:14px;height:14px}
    & .dr-row{min-height:42px;margin-bottom:5px}
    & .dr-cue-title{font-size:20px}
    & .dr-chord-strip span{min-width:35px;font-size:12px;padding-inline:8px}
    & .dr-mode{min-width:66px;height:49px;padding:0 12px}
    & .dr-command{height:50px;gap:4px}
    & .dr-talk{height:36px;padding-inline:11px}
    & .dr-control{gap:7px;--pad-y:13px}
    & .dr-song-heading>.dr-song-hint{display:none}
    & .dr-empty-song{padding:16px;gap:12px}
    & .dr-rail button{flex-basis:137px}
    & .dr-command input{font-size:13px}
    & .dr-command form{gap:2px}
    & .dr-empty{margin:0}
    & .dr-strip:last-child .dr-strip-level button:only-child{background:#ffffff09;border-radius:6px}
    & .dr-stage-bottom{gap:10px;padding:16px}
    & .dr-stage-top{padding:13px}
    & .dr-seq-row{grid-template-columns:72px 17px repeat(16,minmax(0,1fr));gap:3px}
    & .dr-cell{font-size:9px}
    & .dr-hint{display:none}
  }
}
@container dr-page (max-width:640px){
  .dr-root[data-disco-room] {
    & .dr-top{display:flex;flex-wrap:wrap;justify-content:space-between;height:auto;padding-top:9px;padding-bottom:9px;gap:4px}
    & .dr-brand{gap:7px}
    & .dr-brand>svg{width:26px;height:26px}
    & .dr-brand .dr-icon{margin-left:-5px}
    & .dr-tools{gap:1px}
    & .dr-tools .dr-icon{width:30px;height:30px}
    & .dr-tools .dr-export{height:30px;min-height:30px;width:32px}
    & .dr-transport{order:3;flex-basis:100%;gap:12px;justify-content:center}
    & .dr-tempo span{display:block}
    & .dr-tempo button{width:31px;height:32px}
    & .dr-play{height:36px;width:36px}
    & .dr-stage{border-radius:16px;min-height:245px}
    & .dr-stage:after{background:linear-gradient(0deg,#100921db,#10092191 91px,#11082745 120px,transparent 149px);box-shadow:inset 0 0 0 1px #fff1}
    & .dr-stage-bottom:has(.dr-example):before{content:"";position:absolute;inset:-33px 0 0;z-index:-1;background:linear-gradient(0deg,#10092138,#10092185 100px,transparent)}
    & .dr-stage-bottom{padding:14px;align-items:flex-start;flex-direction:column;gap:10px}
    & .dr-stage-bottom .dr-message-body{width:100%;gap:3px}
    & .dr-trace{width:100%;padding:8px 11px;gap:5px;border-radius:12px}
    & .dr-trace svg{height:36px}
    & .dr-count{top:42%;padding:8px 12px;min-width:94px;border-radius:15px}
    & .dr-count strong{font-size:36px}
    & .dr-count span{font-size:11px}
    & .dr-count + .dr-stage-bottom .dr-message-body{display:none}
    & .dr-cue-title,& .dr-message .dr-cue-title{font-size:18px}
    & .dr-cue-code code{font-size:10.5px}
    & .dr-chord-strip{padding:3px;border-radius:10px}
    & .dr-chord-strip span{padding:6px 9px;min-width:35px;border-radius:7px;font-size:11px}
    & .dr-glass{min-height:32px;height:32px}
    & .dr-round{width:32px}
    & .dr-layout{--gutter:12px}
    & .dr-mode{min-width:48px;flex-direction:column;gap:3px;padding:0 7px;letter-spacing:0;font-size:10px;border-radius:13px}
    & .dr-mode svg{width:16px;height:16px}
    & .dr-input-modes{gap:5px}
    & .dr-command{border-radius:14px;padding:5px;gap:4px}
    & .dr-talk{font-size:0;gap:0;width:36px;padding:0;border-radius:10px}
    & .dr-command input{margin-left:4px}
    & .dr-command .dr-ai{width:27px}
    & .dr-enter{height:32px;width:32px}
    & .dr-row nav button{padding-inline:8px;gap:5px;font-size:12px}
    & .dr-row nav button svg{width:14px;height:14px}
    & .dr-style{font-size:12px;padding-inline:7px;gap:4px}
    & .dr-deck-actions{gap:0}
    & .dr-strip{height:69px}
    & .dr-track{padding:7px 8px 2px;gap:9px}
    & .dr-strip-level{margin-inline:9px 4px}
    & .dr-seq-tools,& .dr-seq-bottom,& .dr-code-actions{flex-wrap:wrap;gap:5px}
    & .dr-note{flex-wrap:wrap;max-width:100%}
    & .dr-note label{margin-left:4px;gap:5px;font-size:11px}
    & .dr-note label[title]{width:73px;margin-right:2px}
    & .dr-note button{padding-inline:6px}
    & .dr-seq-row{grid-template-columns:52px 13px repeat(16,minmax(0,1fr));height:27px;gap:2px}
    & .dr-seq-row .dr-row-name{font-size:11px}
    & .dr-seq-row .dr-row-name svg{display:none}
    & .dr-cell span{display:none}
    & .dr-cell{border-radius:4px}
    & .dr-meter{display:none}
    & .dr-listening.dr-capturing{gap:7px;padding:7px 8px 7px 13px}
    & .dr-listening .dr-cap-info small{display:none}
    & .dr-listening .dr-cap-info b{font-size:12px;white-space:normal;line-height:1.1}
    & .dr-listening .dr-soft,& .dr-listening .dr-bright{font-size:12px;padding-inline:9px}
    & .dr-listening .dr-soft svg{display:none}
    & .dr-status{padding:9px 11px;width:100%;justify-content:flex-start}
    & .dr-status .dr-icon{margin-left:auto}
    & .dr-status span{width:calc(100% - 35px)}
    & .dr-capturing{gap:8px;padding-inline:11px 7px}
    & .dr-panel-body{padding:16px}
    & .dr-editor textarea,& .dr-editor>div{font-size:11.5px;padding:10px}
    & .dr-shade{padding:10px;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
    &.dr-theater .dr-control{width:calc(100% - 16px);padding:6px;bottom:9px;gap:5px}
    &.dr-theater .dr-stage-bottom{bottom:74px}
    &.dr-theater .dr-mode{min-width:40px}
  }
}
@container dr-page (max-width:493px){
  .dr-root[data-disco-room] {
    & .dr-layout{--gutter:10px}
    & .dr-stage-top{padding:11px;gap:4px}
    & .dr-stage-top .dr-flex{gap:6px}
    & .dr-demo{font-size:11.5px;gap:5px;padding-inline:11px}
    & .dr-lane-name svg{display:none}
    & .dr-lane-name{font-size:11.5px}
    & .dr-track{display:grid;grid-template-columns:1fr;grid-template-rows:auto 18px;gap:3px;align-content:start;padding:7px 9px 0;min-height:41px}
    & .dr-mixer{gap:5px}
    & .dr-strip{height:73px}
    & .dr-preview{height:17px;margin:0;width:100%;max-width:none}
    & .dr-strip-level{margin:0 4px 3px 9px;height:24px;gap:4px}
    & .dr-lane-name i{display:block;width:5px;height:5px}
    & .dr-strip-level input[type=range]{height:23px}
    & .dr-empty{height:17px;font-size:10px}
    & .dr-row nav button{padding:0 8px;font-size:12px}
    & .dr-section-tools .dr-divider{display:none}
    & .dr-section-tools input{width:110px}
    & .dr-empty-song .dr-bright,& .dr-empty-song .dr-soft,& .dr-arranger .dr-bright,& .dr-arranger .dr-soft{padding:7px 9px;font-size:12px}
    & .dr-empty-song{padding:14px}
    & .dr-song-heading{gap:5px}
    & .dr-song-heading>span{margin:0;font-size:11px}
    & .dr-row nav button svg{display:none}
    & .dr-tools .dr-icon.dr-redo{display:none}
    & .dr-capturing .dr-cap-info small{font-size:11px}
    & .dr-panel-title{height:53px;padding-inline:15px 10px}
    & .dr-control{gap:5px;--pad-y:10px}
    & .dr-mode{min-width:42px}
    & .dr-command input{font-size:12.5px}
    & .dr-command form{gap:1px}
    & .dr-command .dr-ai{width:23px}
    & .dr-status span{max-width:100%}
    & .dr-theme{font-size:12px}
    & .dr-seq-bottom button{padding-inline:4px;font-size:11px}
    & .dr-seq-bottom span{font-size:11px}
  }
}
@container dr-page (max-width:370px){
  .dr-root[data-disco-room] {
    & .dr-brand h1{font-size:15px}
    & .dr-hands span{display:none}
    & .dr-hands{width:32px;padding:0}
    & .dr-listening.dr-capturing{gap:5px;padding-inline:8px 6px}
    & .dr-listening .dr-bright svg{display:none}
    & .dr-brand>svg{width:23px}
    & .dr-tools{gap:0}
    & .dr-transport{gap:7px}
    & .dr-row nav button{font-size:11px;padding-inline:6px}
    & .dr-style{padding-inline:4px}
    & .dr-row .dr-icon{width:27px}
    & .dr-row nav{gap:0}
    & .dr-row nav button{padding-inline:5px}
    & .dr-song-heading>span{order:3;flex-basis:100%;margin-top:4px}
    & .dr-empty-song .dr-flex{gap:5px}
    & .dr-empty-song .dr-bright,& .dr-empty-song .dr-soft{font-size:11px}
    & .dr-mode{min-width:36px;padding-inline:6px}
    & .dr-command .dr-ai{width:22px}
    & .dr-cue-code code{font-size:10px}
    & .dr-talk{width:30px}
    & .dr-chord-strip{max-width:100%;gap:1px}
    & .dr-chord-strip span{padding-inline:7px}
    & .dr-fields{gap:10px}
    & .dr-presets button{padding:10px}
    & .dr-presets button small{font-size:10px}
    & .dr-track-detail .dr-flex{flex-wrap:wrap}
    & .dr-seq-row{grid-template-columns:44px 13px repeat(16,minmax(0,1fr))}
  }
}
@container dr-page (max-width:493px) and (max-height:690px){
  .dr-root[data-disco-room] {
    & .dr-top{padding-block:5px}
    & .dr-stage{min-height:207px}
    & .dr-layout[data-tab="Mixer"] .dr-strip{height:clamp(55px,10.3cqh,70px)}
    & .dr-track{min-height:0;grid-template-rows:auto minmax(0,1fr);padding-block:4px 1px;gap:1px}
    & .dr-preview{height:min(15px,100%)}
    & .dr-strip-level{height:20px;margin-bottom:2px}
    & .dr-row{min-height:35px;margin-bottom:4px}
    & .dr-stage-bottom{gap:6px;padding:10px}
    & .dr-control{--pad-y:7px}
  }
}
@container dr-page (max-height:480px) and (min-width:494px){
  .dr-root[data-disco-room] {
    & .dr-top{height:auto;min-height:52px}
    & .dr-stage{min-height:226px}
    & .dr-control{--pad-y:9px}
    & .dr-stage-bottom{padding:14px}
  }
}
@media(prefers-reduced-motion:reduce){
  .dr-root[data-disco-room] *{transition:none!important;animation:none!important}
}
`
