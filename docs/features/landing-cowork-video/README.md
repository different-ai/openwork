# Video on the Claude Cowork alternative page

Feature key: `landingCoworkVideo` · Deployments: cloud · Author: benjaminshafii

When on, openworklabs.com/alternatives/claude-cowork shows the three-minute
OpenWork walkthrough ("The Best Claude Cowork Alternative for Teams") right
under the hero, and adds a `VideoObject` with its chapters to the page's
structured data so search engines and AI answers can link the video to the page.

![The video section with the flag on](video-on.png)

- The embed uses `youtube-nocookie.com` and loads lazily.
- The landing site reads the flag from Den's public `GET /v1/features`, cached
  for 60 seconds. Turn it on for everyone in `/admin` › Features.
- Turning it off removes the section and the `VideoObject` within a minute;
  nothing is stored. If Den cannot be reached the page renders without the video.
- To try it locally, run the landing app with `DEN_API_URL` pointing at a server
  that returns `{"features":{"landingCoworkVideo":true}}`.
