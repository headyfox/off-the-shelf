# Off the Shelf

Can't decide what to watch? Off the Shelf picks a random movie from your Jellyfin, Emby or Plex library, and from the streaming services you pay for.

![A movie picked at random, with its artwork filling the screen](docs/picker.png)

- **Fair picks.** Every matching movie has the same chance, and nothing repeats until they've all come up.
- **One movie or three.** See three side by side, swap the ones you don't fancy, and open any of them for the summary, director and cast.
- **Say what you want in a sentence:** genre, length, decade, original language, and whether you've seen it.
- **Sign in with the account you already have.** Your profile and watch history come with it.
- **Search for a movie** you already have in mind, across your library and your streaming services at once.
- **Pick together.** Find something nobody has seen yet.
- **Vote on it.** Send a movie to someone, and it goes back and forth until you both say yes. Or send two or three to choose from.
- **Streaming services** such as Netflix and Hulu, by country. This part is optional.
- **Trailers** open in a window inside the picker, when there's one on YouTube.
- **Request what you don't have** through Seerr. This part is optional too.

> **Early release.** The automated tests use stand-in servers. If you try it with a real Jellyfin, Emby or Plex server, please open an issue and say how it went.

## Install

On a computer with [Docker](https://docs.docker.com/engine/install/), run:

```
curl -fsSL https://raw.githubusercontent.com/headyfox/off-the-shelf/main/install.sh | sh
```

It downloads the latest release, starts it, and tells you the address to open from your home network. Setup opens by itself the first time.

**To update,** run the same command again. Your settings, sign-ins, port and Docker networks stay as they are, and if the new version doesn't start, the old one is put back.

- If your account can't use Docker, end the command with `| sudo sh` instead.
- To use another port, end it with `| sh -s -- --port 8100`.
- If an ad blocker stops notifications, `| sh -s -- --dns 1.1.1.1` gives the container its own DNS server.
- It works on Linux, on a Mac, and on Windows inside WSL. [The script](install.sh) is short if you'd like to read it first.

In setup, use your media server's network address, such as `192.168.1.20:8096`. Inside a container, `localhost` means the container itself.

### With Docker Compose

If you'd rather manage it yourself, create a `docker-compose.yml`:

```yaml
services:
  off-the-shelf:
    image: ghcr.io/headyfox/off-the-shelf:latest
    container_name: off-the-shelf
    ports:
      - "8095:8095"
    volumes:
      - settings:/data
    restart: unless-stopped
    # The app needs none of these, so a break-in would have less to work with
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    pids_limit: 100

volumes:
  settings:
```

Run `docker compose up -d`, then open `http://YOUR-DOCKER-COMPUTER:8095` from your home network. To update it, run `docker compose pull` and `docker compose up -d`.

To build it yourself instead, clone this repository and run `docker compose up -d --build`.

![Setup, from your library to streaming services and Seerr](docs/setup.png)

## Who can use it

- **Anyone with an account on your media server can sign in,** and gets a profile the first time. To stop new people joining, turn off **Let new people sign in** in Settings.
- **Administrators on the media server can change settings,** and so can whoever did the setup.
- **Watch history is private** until people choose to share it. The picker asks each person once, and they can change their mind in Settings.
- **Removing or disabling someone on the media server** ends their access here within about five minutes.

## HTTPS

Notifications need an https address, on phones and on computers. So does installing the picker as an app. Put it behind a reverse proxy that provides https, such as Caddy or Nginx Proxy Manager, pointing to port 8095.

## On your phone

Off the Shelf can be installed like an app, and can send a notification when someone wants your vote. Both need an https address, as in the section above. To use it away from home, that address has to work from the internet.

- **iPhone or iPad** (iOS 16.4 or newer): open the address in Safari, tap **Share**, then **Add to Home Screen**. Open it from the new icon and sign in there, because it's kept apart from Safari.
- **Android:** open the address in Chrome, then choose **Install app** or **Add to Home screen** from the menu.

Then turn on notifications in Settings, under **This device**, and press **Send a test**.

Notifications go through Apple's, Google's, Mozilla's or Microsoft's service, depending on the browser, so the container needs to be able to reach it. For iPhones, that's `*.push.apple.com`. No developer account is needed.

## If something goes wrong

| Problem | Try this |
| --- | --- |
| Your media server's address changed and nobody can sign in | `docker exec off-the-shelf node server.js set-address http://NEW-ADDRESS:8096` |
| You want to sign everyone out from the command line | `docker exec off-the-shelf node server.js sign-out-all` |
| It asks for https at home | You're using an address that looks public. Use the local one, or set `ALLOW_HTTP: "true"` under `environment` |
| Notifications don't arrive, and the test says an address can't be reached | An ad blocker such as Pi-hole or AdGuard Home may be blocking it. Allow the address it names: `fcm.googleapis.com` for Chrome and Android, `web.push.apple.com` for Apple, `*.notify.windows.com` for Edge, or `updates.push.services.mozilla.com` for Firefox |
| You want to start over or switch servers | This deletes all of its settings. With the install command: `docker rm -f off-the-shelf && docker volume rm off-the-shelf`, then install it again. With Compose: `docker compose down -v`, then start it again |

After either command, run `docker restart off-the-shelf`.

Environment variables: `ALLOW_HTTP` (lets people sign in from outside without https, which exposes their passwords) and `PORT` (default `8095`, inside the container).

## Group polls (beta)

With three or more people who pick together, **Send to…** lets you tick who's watching tonight and how long to wait. Everyone answers **I'm in**, **Not this one** or **I'm out tonight**:

- **Most say they're in:** it's tonight's movie, straight away.
- **Most say not this one:** a random movie goes out instead. One you searched for ends the poll.
- **Options:** everyone ticks the ones they'd watch, and the most ticks wins.
- **An even split:** someone else in the poll picks what's next, in a random order, and nobody goes twice until everyone has had a turn.
- **Time's up:** anyone who hasn't answered counts as in.

Two people still vote the usual way. Polls are only in the beta, which you can try with:

```
curl -fsSL https://raw.githubusercontent.com/headyfox/off-the-shelf/beta/install.sh | sh -s -- --beta
```

Run the usual command, without `--beta`, to go back. Your settings and sign-ins stay either way.

## Now playing (beta)

Jellyfin administrators get a **Now playing** page. It shows who's watching, on what, and how hard your server is working: whether each one plays as it is or is being converted, why, and whether the conversion is keeping up. You can stop something, or put a message on someone's screen, on devices that allow it.

It uses your own Jellyfin sign-in, so there's nothing to set up. Nobody else can open it, and keys for other apps can't either. It isn't available for Emby or Plex.

It's only in the beta, which you install as shown under Group polls.

## Seerr

If you run [Seerr](https://github.com/seerr-team/seerr), an administrator can connect it under Settings > Seerr, with its address and the API key from Seerr's Settings > General. Search then finds movies you don't have yet, and they get a **Request** button:

- Picking just for yourself, it's there straight away.
- Picking together, it appears once you've both said yes to the movie.
- Never for a movie in your library, or on a streaming service you've ticked.

With Seerr connected, movies also show their IMDb and Rotten Tomatoes ratings, where they have them. Rotten Tomatoes counts its critics. They're looked up through Seerr and kept for a week. This part is in the beta.

Each request goes in under the person's own Seerr account, so Seerr's approval and limits still apply. Seerr knows people by the same Jellyfin, Emby or Plex account, or else by the same name. Someone without a Seerr account is told so.

## Home Assistant

Go to Settings > Dashboards > Add dashboard > Webpage, and enter the picker's address. Someone has to sign in once on each screen. If you open Home Assistant over https, the picker needs an https address too.

Sign in to Plex from a normal browser, because the Home Assistant app may block the sign-in window.

## Other apps

In Settings, under **Other apps**, you can create a key that lets another app pick movies and vote. A key can't change settings, and you can cancel it there at any time.

- **Your own key** picks and votes as you.
- **A key for everyone** does it for anyone who has turned on **Pick together**, which suits a shared Home Assistant. Only administrators can make one, and it stops working if they stop being one.

 A Home Assistant integration that uses these is planned.

Send the key as `Authorization: Bearer YOUR-KEY`. These may still change before version 1.0:

| Request | What it does |
| --- | --- |
| `GET /api/status` | Who the key belongs to, who they share with, and their streaming services |
| `POST /api/pick` | Picks a movie. All optional: `{"who": "together", "filters": {"genre": "Comedy", "length": 120, "decade": 1990, "language": "en", "unwatched": true, "where": ["library", "8"]}}`. With `"count": 3`, `movies` has up to three. `"not": [{"id": "MOVIE-ID", "tmdb": "438631"}]` leaves movies out |
| `GET /api/credits?movie=MOVIE-ID` | Who directed a movie, and up to six of its cast |
| `GET /api/options` | The genres, decades and languages to choose from |
| `GET /api/search?q=dune` | Finds movies by name. `services` is empty for ones that aren't on yours |
| `GET /api/ratings?tmdb=438631` | A movie's ratings, with Seerr: `{"imdb": 7.8, "rt": 91}`. Either is `null` if there isn't one |
| `GET /api/seerr?tmdb=438631` | Whether Seerr has a movie: `{"state": "available"}`, `"requested"` (with `waiting` while it needs approval), `"none"`, or `null` without Seerr |
| `POST /api/seerr/request` | Requests a movie in Seerr as the key's person: `{"tmdb": 438631}` |
| `GET /api/votes` | Votes in progress |
| `POST /api/votes/send` | Sends a movie to someone: `{"to": "PERSON-ID", "movie": "MOVIE-ID", "filters": {}}`. With `"specific": true`, a no ends the vote instead of picking another. With `"movies": ["ID", "ID"]`, they choose one of two or three |
| `POST /api/votes/add`, `/remove` | Puts a movie aside to send later, or takes it out: `{"movie": "MOVIE-ID"}` |
| `POST /api/votes/answer` | Answers a vote: `{"id": "VOTE-ID", "movie": "MOVIE-ID", "yes": true}` |
| `POST /api/votes/end` | Ends a vote: `{"id": "VOTE-ID"}` |

With a key for everyone, add `?as=PERSON-ID` to act as someone, such as `POST /api/pick?as=PERSON-ID`. Sending and answering need it. Without it, `GET /api/votes` lists every vote with whose turn it is.

Send `Content-Type: application/json` with the `POST` ones. Picture addresses in the answers need the key too, unless they start with `https`.

## Privacy

- Sign-in tokens, your TMDB key and your Seerr key stay in the `/data` volume and are never sent to the browser. They aren't encrypted there, so treat that volume as private.
- There is no tracking. The app talks only to your media server and, if you use them, plex.tv, TMDB, Seerr, YouTube and your browser's notification service. Notifications are encrypted, so that service can't read them. It asks YouTube whether a trailer can be played, and your browser loads the player only when you press Trailer. Streaming logos and artwork load from TMDB's image server.
- To disconnect it, remove "Movie picker" from Devices in Jellyfin or Emby, or from Authorized Devices in Plex.

## Limits

- Streaming services don't share your watch history, so the picker can't know what you watched there.
- Streaming titles with fewer than 50 ratings on TMDB are left out.
- Streaming picks link to the movie's TMDB page, not straight into the streaming app.

## Credits

Streaming availability comes from [JustWatch](https://www.justwatch.com), and movie details from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB. TMDB keys are free for non-commercial use, and each installation needs its own.

This project isn't affiliated with Jellyfin, Emby, Plex, Home Assistant, TMDB, JustWatch, YouTube or any streaming service.

The movies and artwork in the pictures are made up.

## Contributors

- [headyfox](https://github.com/headyfox): idea, design decisions and testing
- [Claude](https://claude.ai), an AI assistant made by Anthropic: code, tests and documentation

[MIT license](LICENSE) · [Contributing](CONTRIBUTING.md) · [Reporting a security problem](SECURITY.md)
