// Replays of real OpenWork conversations in which the agent asked a question.
// Each thread is taken from the local session history of the build machine:
// the person's messages, the text the agent wrote before asking, the question
// and its options, and the reply that followed are the real ones. They are
// shortened (tool calls and long listings are left out), and names, home
// folders, drive names and internal project names are replaced.
//
// The replay shows everything the person could read at the time. Tool calls
// carried no explanation, and the agent's thinking was never shown. So where a
// real question arrives with almost nothing above it (`formats`), that is how
// it happened: the agent had explained the choices only to itself.
// `formatsExplained` is the one thread that is not a replay: it is the same
// request answered the way the current wording asks for.

export type ReplayQuestion = {
  header: string;
  question: string;
  multiple?: boolean;
  options: Array<{ label: string; description: string }>;
};

export type ReplayTurn = {
  /** What the person sent. One line, unique across every thread. */
  user: string;
  /** What the agent wrote before it asked. */
  say?: string;
  /** One ask. A real ask often carries two or three questions. */
  ask?: ReplayQuestion[];
  /**
   * The agent's reply: after the answer when it asked, straight away when it did not.
   * Left out where the real question was never answered, because that turn ended there.
   */
  reply?: string;
};

export type ReplayThread = { title: string; source: string; turns: ReplayTurn[] };

const disk: ReplayThread = {
  title: "Check remaining disk space",
  source: "\"Check remaining disk space\": seven turns, the question arrived on turn four",
  turns: [
    {
      user: "check how much space there's left on this machine",
      reply: "There’s `56Gi` available on the main disk (`/`).",
    },
    {
      user: "wait the thing is 460 gb only 17gb is used and ther'es 56gb available how is that possible?",
      reply: [
        "Because `/` is the macOS **System** volume, not the whole user-data disk.",
        "",
        "Your real internal APFS container is:",
        "",
        "- Total: `494.4 GB`",
        "- Used by all APFS volumes: `435.6 GB`",
        "- Free/unallocated: `58.8 GB`",
        "",
        "That `17Gi` is just the sealed macOS system snapshot mounted at `/`. Most of your storage is on the **Data** volume, so the correct interpretation is: your machine has about **55-59 GB free**.",
      ].join("\n"),
    },
    {
      user: "could you find out what is using that space where is it used on that disk we also have an external disk",
      reply: [
        "**Internal Disk**",
        "Most of the used space is in your user folder. Biggest consumers:",
        "",
        "```text",
        "136G  ~/Library",
        " 74G  ~/acme-workspace",
        " 30G  ~/.colima",
        " 19G  ~/.local",
        " 12G  ~/Desktop",
        "```",
        "",
        "**External Disk**",
        "Your external disk is basically empty: `118M` used out of `1.8T`.",
      ].join("\n"),
    },
    {
      user: "cleanup the repo of acme-workspace",
      say: [
        "Here's what I found. The repo has significant bloat from prunable git worktrees:",
        "",
        "**`.git` breakdown (11G):**",
        "- `10G` — `.git/worktrees` (metadata for 15 worktrees, all marked **prunable**)",
        "- `540M` — `.git/modules` (submodule data)",
        "- `191M` — `.git/objects`",
        "",
        "**`_repos` (63G):** These are git submodules — actual project content, not safe to blindly delete.",
        "",
        "Here's the cleanup plan. Let me confirm how aggressive you want to be:",
      ].join("\n"),
      ask: [{
        header: "Cleanup level",
        question: "How aggressive should the acme-workspace cleanup be?",
        multiple: true,
        options: [
          { label: "Prune worktrees + git gc (Recommended)", description: "Run `git worktree prune` + `git gc --prune=now` to reclaim ~10G of dead worktree metadata. Safe, no content lost." },
          { label: "Also delete old task repos", description: "Remove non-submodule task repos in _repos — ~40G+. These are task clones, not submodules." },
          { label: "Also remove old worktrees (12G)", description: "Delete the 12G _repos/old-worktrees directory specifically if it's just accumulated worktrees." },
        ],
      }],
      reply: [
        "Confirmed — `_repos/old-worktrees` is not a submodule, just accumulated worktrees. Cleanup complete. Results:",
        "",
        "| | Before | After | Freed |",
        "|---|---|---|---|",
        "| `.git` | 11G | 717M | **~10.3G** |",
        "| `_repos/old-worktrees` | 12G | 0 (removed) | **12G** |",
        "| **Total repo** | 74G | 51G | **~23G** |",
        "",
        "15 prunable worktrees were cleaned, dead worktree metadata purged and the object store compressed.",
      ].join("\n"),
    },
    {
      user: "actually i just need to get the openwork repo that is part of that do a fresh clone on the external drive",
      reply: [
        "Clone complete at `/Volumes/External/openwork` (4.2G).",
        "",
        "⚠️ Heads up: the ExFAT filesystem is producing `._` AppleDouble files and `non-monotonic index` errors, which will cause ongoing git issues. If you plan to actively work in this repo from the external drive, reformatting it to **APFS** would avoid these problems.",
      ].join("\n"),
    },
  ],
};

const finder: ReplayThread = {
  title: "Finder will not launch",
  source: "\"Finder corruption troubleshooting and launch issue\": five turns, the question arrived on turn four",
  turns: [
    {
      user: "it seems my finder is corrupted i cant launch i =t anymore",
      reply: [
        "Finder is running healthy now -- **0.2% CPU, 170MB RAM**.",
        "",
        "**Root cause:** Your Desktop folder has **5,582 items**. When Finder launches, it tries to render the Desktop and enumerate all those files, causing Finder to spin at 100% CPU and consume all available RAM.",
        "",
        "**What I fixed:**",
        "1. Cleared corrupted Finder preferences, saved state, and caches",
        "2. Set Finder's default window to open **Home** instead of Desktop",
        "3. **Disabled desktop icon rendering** -- this is the key fix",
        "",
        "**To keep Finder healthy:** clean up your Desktop folder. 5,500+ items is far beyond what Finder can render smoothly.",
      ].join("\n"),
    },
    {
      user: "Could you clean up the corrupted items and then we'll try again?",
      say: [
        "There aren't actually individually corrupted files. The real issue is that your Desktop has **5,401 PNG files** (likely screenshots) plus ~170 other files. Finder tries to generate thumbnails and render icons for all of them on the Desktop surface, which causes it to spin out of control.",
        "",
        "The fix is to move those files off the Desktop.",
      ].join("\n"),
      ask: [{
        header: "Desktop cleanup",
        question: "How would you like me to handle the 5,401 PNG files (and other files) on your Desktop?",
        options: [
          { label: "Move all to ~/Desktop-Archive (Recommended)", description: "Creates a ~/Desktop-Archive folder and moves everything there. You can sort through later, and Finder will work immediately." },
          { label: "Organize by type into folders", description: "Creates subfolders on Desktop (Screenshots/, Videos/, PDFs/, etc.) and sorts files into them. Desktop will still have folders visible." },
          { label: "Move PNGs only", description: "Only move the 5,401 PNGs to an archive folder, leave the rest on Desktop." },
        ],
      }],
      reply: "The moves are working but slowly (~1,500 files moved so far). Desktop is iCloud-synced -- that's why each move is slow (triggers sync). I'm running the remaining moves in the background so it won't be interrupted.",
    },
    {
      user: "i think its fixed",
      reply: [
        "Finder is healthy -- 13.7% CPU and 231MB is normal working range. The background move is still running (2,242 moved to archive so far, 3,336 remaining). It'll keep going in the background.",
        "",
        "You might also want to change your macOS screenshot save location so they stop piling up on Desktop.",
      ].join("\n"),
    },
  ],
};

const search: ReplayThread = {
  title: "Search dialog redesign",
  source: "\"Cross message search UI redesign\": one ask with two questions on the first turn",
  turns: [
    {
      user: "search cross messages in openwork is incredible, could you improve the visual part of this, let's design a better ui first, as well as expose a small icon somewhere to allow people to easily share",
      say: "Let me first find how cross-message search is implemented, and set up a worktree.",
      ask: [
        {
          header: "Icon meaning",
          question: "You said \"expose a small icon somewhere to allow people to easily share\" — I want to make sure I build the right thing. Did you mean a search icon for discoverability, or an actual share action?",
          options: [
            { label: "Search icon (discoverability) (Recommended)", description: "A small search icon in the sidebar/topbar that opens cross-message search — 'share' was likely a typo for 'search'" },
            { label: "Share action on results", description: "A share icon on each search result / in the dialog to share the found session" },
            { label: "Both", description: "Search icon for discoverability AND a share affordance" },
          ],
        },
        {
          header: "UI improvements",
          question: "For the visual step-up of the search dialog, which improvements matter most? (I'll propose a design covering the selected)",
          multiple: true,
          options: [
            { label: "Grouped results (Titles / Messages / Recent)", description: "Section headers so users understand why a result matched" },
            { label: "Richer result rows", description: "Workspace badge, role avatar/label, match count per session, better snippet layout" },
            { label: "Better progress/scanning feedback", description: "Progress bar while transcripts are scanned instead of just a counter" },
            { label: "Multiple matches per session", description: "Show up to N matching messages per session, not just the first" },
          ],
        },
      ],
      reply: "Grouping pattern confirmed. Now let me look at the shortcut hook, the dialog wiring in session-route, and the sidebar for the icon placement.",
    },
  ],
};

const node: ReplayThread = {
  title: "Node version for the agent lab",
  source: "\"Agent deployment planning\": twenty-nine turns, questions on turns twenty-eight and twenty-nine",
  turns: [
    {
      user: "how could we prvent these type of issues, Agent Lab can't start on this machine because Node is too old",
      reply: [
        "Good feedback. The real issue here:",
        "",
        "**Node version mismatch (PATH inheritance).** OpenWork launched from Finder/Dock gets macOS's minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), not your shell PATH with Homebrew's newer Node.",
        "",
        "**Fix in agent-lab:** don't rely on `process.env.PATH`. Resolve Node explicitly, verify the version, and fail fast with an actionable message.",
      ].join("\n"),
    },
    {
      user: "can't we package node with openwork?",
      say: [
        "Electron 35.7.5 ships **Node v22.16.0** — which is also below the `>=22.18` requirement. So `ELECTRON_RUN_AS_NODE` wouldn't help either.",
        "",
        "The cleanest fix: **bundle a standalone Node binary** in `apps/desktop/resources/` alongside the opencode sidecar. That way agent-lab always has a known-good Node regardless of what's on PATH.",
      ].join("\n"),
      ask: [{
        header: "Node bundling",
        question: "How should we ensure agent-lab always has a compatible Node?",
        options: [
          { label: "Bundle standalone Node binary (Recommended)", description: "Download a standalone Node binary (>=22.18) into apps/desktop/resources/node/ at build time. Agent-lab uses it directly, no PATH dependency. ~40MB per platform." },
          { label: "Smart resolver, no bundling", description: "Agent-lab resolves Node from: OPENWORK_NODE_BIN env → Homebrew paths → nvm → PATH. Fails fast with clear error if none meet version requirement. No binary shipped." },
          { label: "Bundle Bun instead", description: "Ship Bun runtime (~50MB) instead of Node. Bun is a drop-in Node replacement, faster. Already in the ecosystem." },
        ],
      }],
      reply: [
        "Pushed. Here's what the node resolver does:",
        "",
        "1. **Checks system Node** — `OPENWORK_NODE_BIN` env var, then Homebrew paths, then nvm",
        "2. **Verifies version** — must be `>=22.18`, rejects older versions immediately",
        "3. **Downloads if needed** — fetches Node v22.19.0 from nodejs.org, caches it for future runs",
      ].join("\n"),
    },
    {
      user: "but wso are we bundling node with this?",
      say: [
        "No. Right now it **downloads** Node on-demand at runtime to `~/.openwork/agent-lab/node/`. That's not bundling — it's lazy downloading.",
        "",
        "True bundling means shipping a Node binary inside the OpenWork app itself, so it works offline with zero downloads.",
      ].join("\n"),
      ask: [{
        header: "Bundling approach",
        question: "Do you want to actually ship Node inside the OpenWork app?",
        options: [
          { label: "Ship in app resources (Recommended)", description: "Download Node binary into apps/desktop/resources/node/ during the Electron build. Ship it with the app. Works offline. ~40MB per platform added to app size." },
          { label: "Keep lazy download", description: "Keep the current download-to-cache approach. First run needs internet, subsequent runs use cache. No app size increase." },
        ],
      }],
      reply: [
        "Honestly, lazy download is probably better here:",
        "",
        "- **+40MB per platform** to the app for something most users already have",
        "- Node versions move fast — a bundled binary goes stale",
        "- The download is a one-time ~25MB, cached forever after",
        "",
        "The current approach (check system → download if too old → cache) is the right call.",
      ].join("\n"),
    },
  ],
};

const formats: ReplayThread = {
  title: "File formats across models",
  source: "\"File format support across models\", July 2026: both questions name a \"core fix\" the agent had not described. The first got a typed reply asking for an explanation, the second was dismissed",
  turns: [
    {
      user: "is there a timeline for xml, json and csv files support? 'media type: text/xml' functionality not supported. Its odd that some models do and dont support different formats",
      say: [
        "Let me investigate how file attachments are currently handled and where that \"media type not supported\" error comes from.",
        "",
        "I have the full picture.",
      ].join("\n"),
      ask: [{
        header: "Scope",
        question: "How much of this should I implement now?",
        options: [
          { label: "Core fix (Recommended)", description: "Accept any file, send text-like formats as text/plain, server-side fallback plugin for binaries + tests. Fixes the xml/json/csv complaint." },
          { label: "Minimal xml/json/csv only", description: "Just re-mime text-like attachments to text/plain client-side. Smallest diff; binaries stay blocked at attach time." },
          { label: "Core fix + pasted-path chips", description: "Everything in the core fix, plus pasted local paths render as attachment chips like images. Bigger diff." },
        ],
      }],
    },
    {
      user: "tell me more so i understand the deicsion right now like is this solution going to work how can we know what end model support vs not",
      say: "Good question — let me gather hard evidence on what providers actually accept before defending the design, instead of guessing.",
      ask: [{
        header: "Proceed?",
        question: "Does this address your concerns — should I go ahead with the core fix?",
        options: [
          { label: "Yes, implement core fix (Recommended)", description: "Accept any file; text-like formats → text/plain file parts; binaries → workspace path only; size threshold for inlining; tests." },
          { label: "Yes, plus server fallback plugin", description: "Core fix + generalize the office plugin so unsupported file parts in old sessions get rewritten to text, self-healing existing broken sessions." },
          { label: "Not yet, discuss more", description: "Keep brainstorming the design before any code." },
        ],
      }],
    },
    {
      user: "so what is the thing you're susggesting",
      reply: [
        "The suggestion, in plain terms — three small changes, no conversion layer:",
        "",
        "**1. Accept any file in the composer** (remove the mime allowlist). Every attachment is already copied into the workspace inbox, so the model can always reach it with tools.",
        "",
        "**2. Route each attachment by one rule: \"universally safe, or path\".** Images and PDF stay unchanged. Text-like files (xml, json, csv, yaml, html, code…) are sent as plain text.",
        "",
        "**3. Binaries go by workspace path only**, so the model picks the right tool.",
      ].join("\n"),
    },
  ],
};

const formatsExplained: ReplayThread = {
  title: "File formats, current wording",
  source: "Written for this demo, not a replay: the request behind \"File format support across models\", answered as the current wording asks. The three changes are the agent's own explanation from that session, which there came only after the person had asked for it twice",
  turns: [
    {
      user: "xml, json and csv attachments fail with 'media type: text/xml' functionality not supported, can we support them on every model?",
      reply: [
        "They fail because each provider accepts only a few attachment types: images and PDF work everywhere, while `text/xml`, json and csv are rejected by some. There is no list of what each model accepts, so I will stop sending types a provider may refuse. Three small changes, no conversion layer:",
        "",
        "**1. Accept any file in the composer.** Every attachment is already copied into the workspace inbox, so the model can always reach it with tools.",
        "",
        "**2. Send text-like files (xml, json, csv, yaml, html, code) as plain text.** `@file` mentions already work this way, so it works with every model.",
        "",
        "**3. Send binaries by workspace path only**, so the model picks the right tool.",
        "",
        "I am assuming the smallest change that fixes xml, json and csv is what you want, so I am starting on it now. Showing pasted file paths as attachment chips would be a separate, larger change; tell me if you want it in this pass.",
      ].join("\n"),
    },
  ],
};

const installer: ReplayThread = {
  title: "Self-contained install script",
  source: "\"Agent setup automation\": seventy-nine turns, the run was stopped on turn fifty-one while a question waited",
  turns: [
    {
      user: "i don't want to work with npx let's skip that, you shoudl be able to isolte that purely wihtin an .sh script",
      say: [
        "Understood — drop the npx/npm path entirely. The `install.sh` should be fully self-contained: it downloads the bootstrap CLI file itself and installs it, no npm/npx, no publish needed.",
        "",
        "The CLI is fully self-contained — only `node:` builtins, no dependencies. So `install.sh` can just download that one file and run it.",
        "",
        "One choice: where does `install.sh` download `openwork.mjs` from? It needs a stable URL.",
      ].join("\n"),
      ask: [{
        header: "Where install.sh gets the CLI",
        question: "install.sh needs to download the single self-contained bin/openwork.mjs file. From where?",
        options: [
          { label: "A landing route that serves the file (Recommended)", description: "Add a route that returns the current bin/openwork.mjs, served from the website. Self-hosted, always matches the deployed landing, no GitHub/npm dependency, no pinned commit." },
          { label: "GitHub raw at a pinned tag/commit", description: "Works without landing changes, but pins to a ref that needs bumping, and depends on GitHub raw availability." },
          { label: "GitHub release asset", description: "Publish openwork.mjs as a release asset and have install.sh fetch latest/download. Requires CI to attach the asset to releases." },
        ],
      }],
    },
    {
      user: "continue",
      reply: [
        "I'll go with the self-hosted landing route — it's the cleanest: `install.sh` downloads `bin/openwork.mjs` from the website, always matching the deployed landing, no npm/GitHub/pinned-ref dependency.",
        "",
        "Plan:",
        "1. Add a route `/openwork-bootstrap.mjs` that serves the current `bin/openwork.mjs`.",
        "2. Rewrite `install.sh` to download that file and write an `openwork-bootstrap` wrapper into `~/.local/bin`, no npm/npx.",
        "3. Strip the npx references from `start.md`.",
      ].join("\n"),
    },
  ],
};

export const realQuestionThreads = { disk, finder, search, node, formats, formatsExplained, installer };
