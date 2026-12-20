# Reporting a security problem

Please don't open a public issue. On this repository's **Security** tab, choose **Report a vulnerability**. Include the version, what an attacker could do, and the steps to reproduce it.

Only the latest release gets fixes.

## What the app promises

- Before signing in, a visitor can learn only that this is a picker, which kind of media server it uses, and whether setup is finished.
- Signing in is checked by the media server. Nobody can sign in to a different server after setup.
- Only administrators on the media server, and whoever did the setup, can change settings.
- People can't see each other's names, movies or history unless both have chosen to share.
- Sign-in tokens and the TMDB key never reach the browser.
- A key made for another app can pick and vote as its owner, but can't reach settings, other keys or anything the owner couldn't see. It stops working when it's cancelled, or when its owner loses access.
- A key for everyone can do that for each person who has turned on **Pick together**, and nobody else. Only administrators can make one, any administrator can cancel it, and it stops working if its maker is no longer an administrator.
- Notifications are encrypted for the device they're meant for, and only ever sent to the browser makers' own services.

If you find a way around any of these, please report it.

## Known limits

- First setup is accepted only from a home network, judged by the visitor's address and the address they typed. A proxy that hides visitors' addresses can defeat this, so finish setup before making the app reachable from the internet.
- Someone who keeps guessing can lock an account out of new sign-ins for up to 15 minutes. Devices already signed in carry on working.
- The app can be shown inside another page, so that Home Assistant can embed it.
- Files in `/data` are not encrypted.
