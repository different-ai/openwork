/** An offline, interactive site. Playwright fulfills these pages inside Chromium. */
export const guide = "https://coast.example"
const pages = {
  "/": ["The island guide", "Three walks along the shore", "Find a route for a quiet morning on the coast.", "/headland", "Explore the headland"],
  "/headland": ["Headland trail", "Above the lighthouse", "4.8 km   ·   90 minutes   ·   Moderate climb", "/harbor", "Next walk"],
  "/harbor": ["Harbor walk", "Past the fishing boats", "1.2 km   ·   25 minutes   ·   Step-free", "/dunes", "Next walk"],
  "/dunes": ["Dune path", "Through the marram grass", "2.1 km   ·   35 minutes   ·   Sandy trail", "/", "All walks"],
}

export function guidePage(path) {
  const [title, headline, detail, next, action] = pages[path] ?? pages["/"]
  return `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title} · Coast</title>
  <style>
    *{box-sizing:border-box}body{margin:0;background:#faf8ef;color:#103e42;font:16px system-ui}
    header,nav,footer,form{display:flex;align-items:center;gap:26px}header,footer{justify-content:space-between;padding:20px 40px}
    header{border-bottom:1px solid #d6d9d1}strong{font:italic 700 30px Georgia,serif;letter-spacing:-1px}
    a{color:inherit;text-decoration:none}nav a:hover{text-decoration:underline}main{display:grid;grid-template-columns:1fr 46%;gap:36px;margin:32px 40px 26px;align-items:center}
    svg{display:block;width:100%;border-radius:12px}h1{font:normal 56px/1.04 Georgia,serif;letter-spacing:-2px;margin:13px 0 16px}
    p{line-height:1.55;margin:0 0 28px;color:#456260}small{font:600 12px system-ui;letter-spacing:2px;text-transform:uppercase}
    main a,button{background:#103e42;color:white;border-radius:24px;border:0;padding:13px 20px;font:600 15px system-ui;display:inline-block;cursor:pointer}
    footer{border-top:1px solid #d6d9d1}form{gap:8px}input{font:16px system-ui;background:transparent;border:1px solid #a6b4ac;border-radius:24px;padding:10px 16px;width:260px}
    button{padding:11px 18px}output{font-size:15px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  </style>
  <header><strong><a href="/">Coast</a></strong><nav><a href="/headland">Headland</a><a href="/harbor">Harbor</a><a href="/dunes">Dunes</a></nav></header>
  <main><section><small>${path === "/" ? "Field notes · No. 04" : title}</small><h1>${headline}</h1><p>${detail}</p><a href="${next}">${action} &nbsp; →</a></section>
    <svg viewBox="0 0 400 335" role="img" aria-label="Illustration of a lighthouse above the sea">
      <rect width="400" height="335" fill="${path === "/harbor" ? "#f8c79f" : "#b9ddda"}"/>
      <circle cx="290" cy="88" r="46" fill="#ff8056"/>
      <path fill="#399697" d="M0 174H400V335H0z"/><path fill="#247676" d="M0 198Q210 161 400 216V335H0z"/>
      <path fill="#194e51" d="M0 153L125 136L213 190L279 249L144 270L0 286z"/>
      <path fill="#f4edcf" d="M112 156L122 74H145L155 156z"/>
      <path fill="#c85c46" d="M118 99H148L150 116H116zM114 75V60L134 46L153 60V75Z"/>
      <path fill="#fff8d7" d="M122 62H145V70H122Z"/>
      <path fill="#67956b" d="M0 143L157 151L211 196L153 204L0 318Z"/>
      <path fill="#dda85b" d="M0 208Q82 160 156 213L286 335H0Z"/>
      <path fill="#123f41" d="M0 318Q96 260 162 273L365 335H0Z"/>
      <g stroke="#fff7ce" stroke-width="3" fill="none">
        <path d="M307 223h41m-15 8h47m-79 57h49m-124-81h26"><animateTransform attributeName="transform" type="translate" values="-7 0;7 0;-7 0" dur="3s" repeatCount="indefinite"/></path>
      </g>
    </svg>
  </main>
  <footer><form><input maxlength="36" placeholder="Name your itinerary" aria-label="Itinerary name"><button>Save</button></form><output>On this device only</output></footer>
  <script>document.querySelector("form").onsubmit=e=>{e.preventDefault();const text=document.querySelector("input").value.trim();if(text)document.querySelector("output").textContent="Saved · "+text}</script>
  </html>`
}
