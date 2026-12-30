# Start in the computer's language

`systemLanguage` · cloud and self-hosted · owner: PaulJacome · off by default

Turn this on and OpenWork starts in the computer's language the first time it opens, when the app has that language. Without it, every new install starts in English until the person finds Settings › Appearance.

The app compares the languages set on the computer, in order, with the ones it ships. A regional variant uses the closest one: Brazilian Portuguese for Portugal, Simplified Chinese only for people who read Simplified Chinese. When none matches, it stays in English.

The language is saved on the device the first time, so it does not change later if the computer's settings change. A language chosen in Settings › Appearance always wins.

![The first screen in Spanish on a computer set to Latin American Spanish](first-launch.png)

![The same computer after choosing French in Settings and restarting](saved-language.png)

**Who notices it.** New installs, and people who have used OpenWork without ever choosing a language: they see their computer's language after the next start. Translations are not complete in every language, so some screens can still show English.

**Before sign-in.** The language is needed before the first screen, so the app reads the deployment's public list of features. Organization and member settings do not apply here. Computers set to English skip the request. The others wait for the answer for at most 1.5 seconds, and start in English if it does not arrive.

**Turning it off.** New installs start in English again. Anyone who already started in another language keeps it, and can change it in Settings › Appearance.

To try it, turn it on for everyone on a test deployment, set the computer to French and open a new profile. The first screen should be in French.

`apps/app/tests/system-language.test.ts` covers the matching, the switch and the wait.
