# Contributing

Bug reports from people running real servers are the most useful help right now.

## Try it without a media server

You need Node 22 or newer. Nothing has to be installed first.

    npm run demo

This starts the app on port 8095 with made-up movies, and prints who you can sign in as. Use `npm run demo -- --setup` to try setup too.

## Tests

    npm test                                             # the server, against stand-in Jellyfin, Emby, Plex and TMDB
    npm install && npx playwright install chromium       # once, for the next one
    npm run test:browser                                 # clicks through the real pages

## How it fits together

- `server.js` serves the pages, keeps the settings, and makes every call to the media servers and TMDB.
- `picker.js` chooses the movie: filters, even odds, no repeats, and what's on streaming.
- `votes.js` holds the rules for voting, and `push.js` encrypts and sends notifications.
- `public/index.*` is the picker's page, with voting in `public/votes.js` and searching in `public/search.js`, and `signin.*`, `setup.*` and `settings.*` are what they sound like. `public/common.js` is shared.
- Every server route is listed in one table with who may use it: anyone, first setup, a signed-in person, or an administrator.
- `tests/mocks.js` holds the stand-in servers. `tests/proxies/check.sh` tries the container behind nginx and Caddy, and needs Docker.
- `tests/install.sh` tries `install.sh` with real containers. It needs Docker too, and removes any container named `off-the-shelf`.
- The app runs with Node's permission limits, set in the `Dockerfile`, so it can only open its own folder and `/data`. The tests use the same limits.

Please keep the app free of runtime dependencies and build steps. Never send a token or key to the browser, and add a test for anything you change.

## Releasing

1. Change the version in `package.json` and add it to `CHANGELOG.md`.
2. Open a pull request and merge it once the tests pass. `main` doesn't accept direct changes.
3. On GitHub, create a release from `main` with a new tag that matches the version, such as `v0.2.1`.

GitHub tests it and publishes the image.
