# Changelog

## 0.6.0-beta.6

- Ratings from IMDb and Rotten Tomatoes on each movie, where they have them. They come through Seerr, so it has to be connected

## 0.6.0-beta.5

- Choose the language movies were made in, such as **English**, in the sentence under the picker. It works for your library and for streaming, and needs a TMDB key. Searching by name still finds everything

## 0.6.0-beta.4

Everything from the alphas, 0.7.0-alpha.1 to alpha.4:

- Now playing, for Jellyfin administrators: who's watching what, whether it's being converted and why, with a button to stop it or send a message
- Three movies stand on a shelf. Picking again slides them off, and the new ones drop into place. It stays still if your device is set to reduce motion
- The sign-in page has a shelf too
- Updates show up right away, even behind a proxy that keeps copies of files, such as Nginx Proxy Manager with Cache Assets on

## 0.6.0-beta.3

- Everything in 0.5.3: three movies at a time, and a closer look at one
- Sending from there starts a group poll when two or more others are watching. After a tie, whoever picks next can send all three

## 0.6.0-beta.2

- Settings fills the window: three columns on a desktop, two on a tablet, one on a phone

## 0.6.0-beta.1

A test version. Install it with `--beta`, as the README says.

- Group polls: send a movie, or two or three options, to three or more people. Most saying yes settles it, an even split hands the next pick to someone else, and anyone can be out tonight

## 0.5.3

- See three movies at a time. Choose **three movies** in the sentence under the picker, swap any one of them, or send all three to someone to choose from
- Open a movie for a closer look: when it would end, the summary, the director and the cast

## 0.5.2

- Seerr is now an optional step in first-time setup, after streaming. It's still in Settings too

## 0.5.1

- Request movies you don't have through Seerr, under your own Seerr account. Picking together, once you've both said yes

## 0.5.0

- Search for a movie by name, in your library and on your streaming services
- Send two or three movies to choose from. They're saved to your account until you send them
- A no to a movie you searched for ends the vote and tells you, instead of picking another one

## 0.4.0

- Administrators can make a key that works for everyone who picks together, for a shared Home Assistant
- Clearing tonight's movie now clears it for both people, and tells the other one who did it
- Install or update with a single command

## 0.3.0

- Keys for other apps, such as Home Assistant, to pick movies and vote as you
- Failed sign-ins are listed in Settings for administrators, and in the container's log
- A more locked-down container. To get all of it, copy the new lines from the README into your `docker-compose.yml`
- Install Off the Shelf on phones and computers like an app, with notifications when it's your turn to vote. This needs an https address
- Vote on a movie together. Send one to someone you share with, and it goes back and forth until you've both said yes
- Add a logo, shown on the sign-in page, in the browser tab and when the app is saved to a phone's home screen
- Choose which streaming services to look on, from a menu in the sentence
- Choose movies on the server instead of in the browser. It looks and works the same, opens faster with big libraries, and is the groundwork for voting and Home Assistant

## 0.2.1

- Show the TMDB logo beside the credit for its data
- Fix the Remove button in Settings forgetting it had been pressed when another change finished saving

## 0.2.0

First complete release. (0.1.0 was uploaded without some of its files.)

- Random picks from Jellyfin, Emby, Plex and streaming services
- Full-screen artwork, with filters written as a sentence
- Sign in with a media server account, with a profile for each person
- Picking together, for people who choose to share
- Trailers from YouTube
- Setup in the browser
