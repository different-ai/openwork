# Gray theme

`grayTheme` · cloud and self-hosted · owner: PaulJacome · off by default

Turn this on to add **Gray** to the themes in Settings › Appearance, next to System, Light and Dark. It is a neutral mid-gray for people who find Light too bright and Dark too dark.

Gray is drawn on top of the Light theme: the page keeps `data-theme="light"` and adds `data-palette="gray"`, which replaces the color tokens in `apps/app/src/styles/theme-gray.css`. Components need no change, and the operating system still sees a light app. On Windows, the strip behind the minimize, maximize and close buttons becomes transparent in Gray so the page color shows through; the other themes keep the system colors.

Turning this off hides Gray from people who have not picked it. Someone already using Gray keeps it, and still sees it in the list, until they choose another theme. The choice is stored on the device only.

To try it, open Settings › Appearance, choose Gray, restart the app and check that it opens in Gray without a white flash. Watch for text that is hard to read and for floating windows, which keep the light window background while they load.

`apps/app/tests/theme-gray.test.ts` checks the contrast of text and controls. Checked on Windows; not checked on macOS or Linux.

![Gray in Settings › Appearance](gray-theme.png)
