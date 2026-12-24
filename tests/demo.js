// `npm run demo`: try the app with made-up movies and no media server.
const {world} = require('./app.js');
const {viewers, finished} = require('./mocks.js');
(async () => {
  const w = await world({port: process.env.PORT || 8095});
  if (!process.argv.includes('--setup')) {
    await w.setUp(); await w.call('/settings/tmdb', {key: 'tmdb-key'}); await w.call('/settings/services', {region: 'US', services: [{id: 8, name: 'Netflix'}]});
    w.jellyfin.state.sessions = viewers(); w.jellyfin.state.activity = finished();
    if (process.argv.includes('--seerr')) await w.call('/settings/seerr', {url: w.at.seerr, key: 'seerr-key'});
  }
  console.log(`Demo ready at ${w.url}\nSign in as sam (administrator), alex or kim, with the password: correct\nFor setup, the Jellyfin address is ${w.at.jellyfin} and the TMDB key is tmdb-key.`);
  process.on('SIGINT', async () => { await w.close(); process.exit(0); });
})();
