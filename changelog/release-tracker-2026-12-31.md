# Release Changelog Tracker

Internal preparation file for release summaries. This is not yet published to the changelog page or docs.

## v0.18.85

#### Commit
`59253b09`

#### Released at
`2026-12-31T02:00:42Z`

#### Title
Recover from model errors without losing your message

#### One-line summary
Chat explains why a model failed and keeps your draft, you can test your own models, and idle browser tabs use less memory.

#### Pull requests
| PR | Audience | Decision | Reason |
|---|---|---|---|
| #8866 | everyone | Omitted | Cloud chats are off by default |
| #8865 | everyone | Omitted | Typing performance fix with several chats open |
| #8863 | everyone | Included | Fewer gaps in long chats when scrolling or resizing |
| #8864 | desktop users | Omitted | Narrow startup fix for the earlier chat engine |
| #8067 | self-hosters | Included | Automatic library tracing now runs on a sample of API processes |
| #8852 | internal | Omitted | Startup diagnostics only |
| #8862 | everyone | Omitted | Cloud chats are off by default |
| #8859 | everyone | Omitted | Cloud chats are off by default |
| #8857 | everyone | Omitted | Cloud chats are off by default |
| #8861 | everyone | Omitted | Cloud chats are off by default |
| #8855 | everyone | Omitted | Chat and Projects is opt-in |
| #8856 | everyone | Omitted | Cloud chats are off by default |
| #8850 | everyone | Omitted | Small draft safeguard when deleting a group, mostly for the opt-in Projects sidebar |
| #8848 | everyone | Omitted | Cloud chats are off by default |
| #8847 | everyone | Omitted | Cloud chats are off by default |
| #8838 | everyone | Omitted | Cloud chats are off by default |
| #8816 | everyone | Omitted | Cloud chats are off by default |
| #8854 | everyone | Included | Interactive views can ask for the microphone or camera without admin setup |
| #8837 | everyone | Included | Quote selected text in the current chat |
| #8851 | everyone | Included | Views that ask for permissions open, and Retry view reloads only the view |
| #8853 | everyone | Omitted | Cloud chats are off by default |
| #8845 | desktop users | Omitted | Narrow Automations fix when a progress report fails |
| #8844 | internal | Omitted | Startup diagnostics only |
| #8843 | everyone | Included | No repeat of a request to a model that is gone |
| #8842 | everyone | Included | Unsent drafts stay available for retry |
| #8841 | everyone | Included | Retry continues a partial reply or checks earlier actions |
| #8840 | internal | Omitted | Usage measurement only |
| #8839 | everyone | Included | Specific guidance for provider connection failures |
| #8849 | everyone | Omitted | Cloud chats are off by default |
| #8644 | admins | Omitted | Personal drives are off by default |
| #8846 | everyone | Omitted | Connecting a computer over SSH needs Computer terminals, which is off by default |
| #8821 | everyone | Included | First message works when signed out |
| #8831 | everyone | Omitted | Cloud chats are off by default |
| #8832 | everyone | Included | Queued follow-ups explain what they are waiting for |
| #8801 | everyone | Omitted | Saves a duplicate Groq request; the error shown is the same |
| #8799 | everyone | Included | Groq moderation models left out of the model list |
| #8800 | everyone | Included | Rejected requests offer a different model instead of a repeat |
| #8820 | everyone | Included | Warning before sending again to a model that just failed |
| #8822 | desktop users | Included | Test a personal model connection |
| #8833 | everyone | Omitted | Cloud chats are off by default |
| #8835 | everyone | Omitted | Cloud chats are off by default |
| #8834 | everyone | Omitted | Cloud chats are off by default |
| #8829 | desktop users | Included | Mac artifact windows stay open; extension permission prompts are in alpha |
| #8827 | admins | Omitted | Extensions are in alpha and off by default |
| #8826 | admins | Omitted | Extensions are in alpha and off by default |
| #8824 | admins | Omitted | Extensions are in alpha and off by default |
| #8823 | admins | Omitted | Extensions are in alpha and off by default |
| #8814 | internal | Omitted | Local development setting for extension authors |
| #8819 | everyone | Omitted | Cloud chats are off by default |
| #8818 | internal | Omitted | Usage measurement only |
| #8803 | admins | Omitted | Extensions are in alpha and off by default |
| #8815 | admins | Omitted | Extensions are in alpha and off by default |
| #8807 | desktop users | Omitted | Narrow fix for views when a script calls the tool |
| #8809 | desktop users | Included | Ollama models keep their tool support setting |
| #8808 | everyone | Included | Plain chats work with models that have tools turned off |
| #8805 | everyone | Included | Qwen4 no longer offers an unsupported reasoning level |
| #8806 | desktop users | Included | Unloaded tabs stay in the chat and can be reopened |
| #8763 | everyone | Omitted | Chat and Projects is opt-in |
| #8802 | admins | Omitted | Extensions are in alpha and off by default |
| #8804 | admins | Omitted | Extensions are in alpha and off by default |
| #8651 | desktop users | Included | Idle browser tabs slow down and unload by default |
| #8792 | admins | Included | Blocked command messages no longer repeat the command |
| #8796 | everyone | Included | Exact tool names rank first in search |
| #8791 | everyone | Omitted | Clearer error when a connector can't list its tools |
| #8794 | admins | Omitted | Extensions are in alpha and off by default |
| #8797 | everyone | Included | Compact right-click menus in web browsers |
| #8793 | everyone | Included | Billing guidance when a provider requires payment |
| #8787 | everyone | Included | Reconnect offered for invalid or expired keys |
| #8786 | everyone | Included | Draft kept after a rejected key or model |
| #8788 | admins | Omitted | Extensions are in alpha and off by default |
| #8789 | admins | Omitted | Extensions are in alpha and off by default |
| #8783 | Slack users | Included | Tables line up in scheduled posts sent as a member |
| #8782 | admins | Omitted | Agents are in private alpha |
| #8781 | everyone | Omitted | Chat and Projects is opt-in |
| #8780 | everyone | Included | Click a proposed automation to review it and turn it on |
| #8779 | admins | Omitted | Extensions are in alpha and off by default |
| #8775 | admins | Omitted | Extensions are in alpha and off by default |
| #8774 | admins | Omitted | Extensions are in alpha and off by default |
| #8772 | admins | Omitted | Extensions are in alpha and off by default |
| #8773 | admins | Omitted | Extensions are in alpha and off by default |
| #8770 | admins | Omitted | Extensions are in alpha and off by default |
| #8768 | everyone | Omitted | Commands on another computer need Computer terminals, which is off by default |
| #8817 | desktop users | Omitted | First-launch animation is off by default |

#### Behavior changes and removals
- The desktop browser slows hidden idle tabs and unloads eligible reference pages after ten idle minutes. The two rollout switches for this are gone.
- Interactive views can ask for the microphone or camera by default. The rollout switch is gone, and earlier overrides no longer apply.
- Selecting text in a reply offers **Add to chat** and **Ask in side chat** instead of **Start a side chat**.
- When a provider rejects a request as invalid or too large, chat offers **Change model** instead of Retry.
- Groq moderation models are hidden from the model list. A chat that used one asks for another model.
- Qwen4 no longer lists Medium reasoning when the provider supplies no levels.
- Right-click menus in web browsers are compact and have no icons.
- With Sentry on a self-hosted deployment outside Render, automatic library tracing now runs on a sample of API processes (12.5% by default) instead of all of them.

#### Lines of code changed since previous release
323275 lines changed since `v0.18.84` (308761 insertions, 14514 deletions).
