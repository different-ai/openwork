export const COWORK_VIDEO_ID = "pKR-mX7BiWE";

export const coworkVideo = {
  title: "The Best Claude Cowork Alternative for Teams",
  description:
    "A short walkthrough of OpenWork, the open-source alternative to Claude Cowork: make a PowerPoint deck from call notes, bring your skills, Claude plugins and MCP servers, and share a skill with your whole team.",
  uploadDate: "2026-12-02T09:51:19-08:00",
  duration: "PT2M57S",
  chapters: [
    { start: 0, end: 18, name: "What people picture when they hear open-source Cowork alternative" },
    { start: 18, end: 30, name: "A desktop app for the rest of your team" },
    { start: 30, end: 43, name: "Demo: make a PowerPoint deck from customer call notes" },
    { start: 43, end: 58, name: "Any model: Claude, GPT, Gemini and more" },
    { start: 58, end: 82, name: "Your skills, Claude plugins and MCP servers carry over" },
    { start: 82, end: 100, name: "Sharing a skill with your team" },
    { start: 100, end: 128, name: "Works in Claude Code, Codex and Cursor too" },
    { start: 128, end: 148, name: "Slack bots, web interface, spend per team, SSO, permissions" },
    { start: 148, end: 163, name: "OpenWork Cloud or self-host, free up to 5 users" },
    { start: 163, end: 177, name: "Get OpenWork" }
  ]
} as const;

const watchUrl = `https://www.youtube.com/watch?v=${COWORK_VIDEO_ID}`;

export const coworkVideoSchema = {
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: coworkVideo.title,
  description: coworkVideo.description,
  uploadDate: coworkVideo.uploadDate,
  duration: coworkVideo.duration,
  thumbnailUrl: `https://i.ytimg.com/vi/${COWORK_VIDEO_ID}/maxresdefault.jpg`,
  contentUrl: watchUrl,
  embedUrl: `https://www.youtube-nocookie.com/embed/${COWORK_VIDEO_ID}`,
  publisher: { "@type": "Organization", name: "OpenWork", url: "https://openworklabs.com" },
  hasPart: coworkVideo.chapters.map((chapter) => ({
    "@type": "Clip",
    name: chapter.name,
    startOffset: chapter.start,
    endOffset: chapter.end,
    url: `${watchUrl}&t=${chapter.start}`
  }))
};
