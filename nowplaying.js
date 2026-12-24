// What people are watching on Jellyfin right now, for its administrators. It uses the token of whoever is asking, so Jellyfin decides what they can see.
const TICKS = 1e7;                             // Jellyfin counts time in ten-millionths of a second
const CODECS = {hevc: 'HEVC', h265: 'HEVC', h264: 'H.264', avc: 'H.264', av1: 'AV1', vp9: 'VP9', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', vc1: 'VC-1', aac: 'AAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', truehd: 'TrueHD', dts: 'DTS', flac: 'FLAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis'};
const codec = c => c ? CODECS[String(c).toLowerCase()] || String(c).slice(0, 20).toUpperCase() : '';
const CARDS = {nvenc: 'Nvidia graphics', qsv: 'Intel graphics', vaapi: 'Graphics chip', amf: 'AMD graphics', videotoolbox: 'Apple graphics', v4l2m2m: 'Graphics chip', rkmpp: 'Graphics chip'};
const size = (w, h) => !w && !h ? '' : w > 3000 || h > 1700 ? '4K' : w > 1900 || h > 1000 ? '1080p' : w > 1200 || h > 700 ? '720p' : 'SD';
const channels = n => !n ? '' : n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : `${n} channels`;
const words = (...list) => list.filter(Boolean).join(' ');

// Jellyfin's reasons, in the order that explains the most. Each gets the names of the two formats.
const REASONS = [
  ['VideoCodecNotSupported', v => `this device can’t play ${v.video || 'this kind of'} video`],
  ['VideoRangeTypeNotSupported', () => 'this device can’t show this kind of HDR'],
  ['VideoBitDepthNotSupported', () => 'this device can’t play 10-bit video'],
  ['VideoProfileNotSupported', v => `this device can’t play this kind of ${v.video || 'video'}`],
  ['VideoLevelNotSupported', v => `this ${v.video || 'video'} is too demanding for this device`],
  ['VideoResolutionNotSupported', () => 'the picture is too big for this device'],
  ['VideoFramerateNotSupported', () => 'this device can’t play that many frames a second'],
  ['SubtitleCodecNotSupported', () => 'this device can’t show these subtitles, so they’re being added to the picture'],
  ['ContainerBitrateExceedsLimit', () => 'it’s over the quality limit set for this device or connection'],
  ['VideoBitrateNotSupported', () => 'it’s over the quality limit set for this device or connection'],
  ['InterlacedVideoNotSupported', () => 'this device can’t play interlaced video'],
  ['AnamorphicVideoNotSupported', () => 'this device can’t play video of this shape'],
  ['RefFramesNotSupported', v => `this ${v.video || 'video'} is too demanding for this device`],
  ['VideoCodecTagNotSupported', v => `this device can’t play this kind of ${v.video || 'video'}`],
  ['AudioCodecNotSupported', v => `this device can’t play ${v.audio || 'this kind of'} sound`],
  ['AudioChannelsNotSupported', () => 'this device can’t play that many sound channels'],
  ['AudioBitrateNotSupported', () => 'the sound is over this device’s limit'],
  ['AudioSampleRateNotSupported', () => 'this device can’t play this kind of sound'],
  ['AudioBitDepthNotSupported', () => 'this device can’t play this kind of sound'],
  ['AudioProfileNotSupported', () => 'this device can’t play this kind of sound'],
  ['SecondaryAudioNotSupported', () => 'this device can’t switch to that sound track by itself'],
  ['AudioIsExternal', () => 'the sound is in a separate file'],
  ['ContainerNotSupported', () => 'this device can’t open this kind of file'],
  ['DirectPlayError', () => 'playing the file as it is didn’t work'],
];

// How it's being played: 'direct' (as it is), 'repackaged' (same video and sound, another wrapper), 'sound', or 'video', the only one that's hard work.
function playback(s){
  const item = s.NowPlayingItem, state = s.PlayState || {}, t = s.TranscodingInfo, streams = item.MediaStreams || [];
  const video = streams.find(x => x.Type === 'Video') || {}, audio = streams.find(x => x.Type === 'Audio' && x.Index === state.AudioStreamIndex) || streams.find(x => x.Type === 'Audio') || {};
  const from = {video: codec(video.Codec), audio: codec(audio.Codec)}, source = words(size(video.Width, video.Height), from.video);
  const soundNow = words(from.audio, channels(audio.Channels));
  if (!t || state.PlayMethod !== 'Transcode') return {how: 'direct', video: source, sound: soundNow, mbps: rate(item.Bitrate || video.BitRate)};
  const how = !t.IsVideoDirect && video.Codec ? 'video' : !t.IsAudioDirect ? 'sound' : 'repackaged';
  const reasons = [].concat(t.TranscodeReasons || []).flatMap(x => String(x).split(/,\s*/)), found = REASONS.find(([k]) => reasons.includes(k) && !(how === 'sound' && /^(Video|Subtitle)/.test(k)));
  const fps = video.RealFrameRate || video.AverageFrameRate, speed = how === 'video' && t.Framerate > 0 && fps > 0 ? Math.round(t.Framerate / fps * 10) / 10 : null;
  const card = String(t.HardwareAccelerationType || 'none').toLowerCase(), to = words(size(t.Width, t.Height), codec(t.VideoCodec)), toSound = words(codec(t.AudioCodec), channels(t.AudioChannels));
  return {
    how, why: found ? found[1](from) : '', speed, mbps: rate(t.Bitrate), by: how !== 'video' ? '' : card === 'none' ? 'Processor' : CARDS[card] || 'Graphics chip',
    video: how === 'video' && to && to !== source ? `${source || 'Original'} to ${to}` : source,
    sound: !t.IsAudioDirect && toSound && toSound !== soundNow ? `${soundNow || 'Original'} to ${toSound}` : soundNow,
  };
}
const rate = bits => bits > 0 ? Math.max(.1, Math.round(bits / 1e5) / 10) : null;

function title(item){
  if (item.Type !== 'Episode' || !item.SeriesName) return {title: item.Name || 'Something', note: item.ProductionYear ? String(item.ProductionYear) : ''};
  const n = [item.ParentIndexNumber != null && `season ${item.ParentIndexNumber}`, item.IndexNumber != null && `episode ${item.IndexNumber}`].filter(Boolean).join(', ');
  return {title: item.SeriesName, note: [n && n[0].toUpperCase() + n.slice(1), item.Name].filter(Boolean).join(': ')};
}
// Which item's picture to ask for. Null if there isn't one
const art = i => ({
  wide: i.BackdropImageTags?.length ? i.Id : i.ParentBackdropImageTags?.length ? i.ParentBackdropItemId : null,
  poster: i.Type === 'Episode' && i.SeriesId && i.SeriesPrimaryImageTag ? i.SeriesId : i.ImageTags?.Primary ? i.Id : null,
});

// jellyfin(me, route, options) asks as this person. isPrivate says whether an address is on a home network.
module.exports = ({jellyfin, isPrivate, Fail, log = console.log}) => {
  async function get(me, route){
    const r = await jellyfin(me, route);
    if (r.status === 401 || r.status === 403) throw new Fail(403, 'Jellyfin says this account isn’t an administrator.');
    if (!r.ok) throw new Fail(502, `Jellyfin answered with error ${r.status}. Try again in a minute.`);
    return r.json();
  }
  const playing = async me => (await get(me, '/Sessions?activeWithinSeconds=600')).filter(s => s.NowPlayingItem && s.Id);

  // Only what the page shows. Jellyfin's own answer has more, such as people's addresses.
  function view(s){
    const item = s.NowPlayingItem, state = s.PlayState || {}, commands = s.SupportedCommands || [], length = item.RunTimeTicks / TICKS || 0, from = s.RemoteEndPoint;
    return {
      id: s.Id, who: s.UserName || 'Someone', device: s.DeviceName || s.Client || 'a device', app: s.Client || '', ...title(item), art: art(item),
      at: Math.round(state.PositionTicks / TICKS) || 0, length: Math.round(length), paused: !!state.IsPaused, away: !!from && !isPrivate(from.replace(/^\[([^\]]*)\].*$/, '$1').replace(/^(\d+(?:\.\d+){3}):\d+$/, '$1')),
      canStop: !!(s.SupportsMediaControl ?? s.SupportsRemoteControl), canMessage: commands.includes('DisplayMessage'), ...playback(s),
    };
  }
  const HARD = {video: 0, sound: 1, repackaged: 2, direct: 3};      // whatever works the server hardest comes first
  async function list(me){
    const [now, before] = await Promise.all([playing(me), recent(me).catch(() => [])]);
    return {playing: now.map(view).sort((a, b) => HARD[a.how] - HARD[b.how] || a.who.localeCompare(b.who) || a.id.localeCompare(b.id)), recent: before};
  }

  // From Jellyfin's own activity log, which already words each one, in the server's language
  async function recent(me){
    const since = new Date(Date.now() - 864e5).toISOString(), d = await get(me, `/System/ActivityLog/Entries?limit=100&hasUserId=true&minDate=${encodeURIComponent(since)}`);
    return (d.Items || []).filter(x => x.Type === 'VideoPlaybackStopped' && x.Name).slice(0, 6).map(x => ({text: String(x.Name).slice(0, 200), at: Date.parse(x.Date) || 0}));
  }

  // The id has to belong to something that's playing now, so nothing else can be reached with it.
  async function find(me, id){
    const s = (await playing(me)).find(x => x.Id === id);
    if (!s) throw new Fail(404, 'That has already stopped.');
    return s;
  }
  async function send(me, route, body){
    const r = await jellyfin(me, route, {method: 'POST', body});
    if (!r.ok) throw new Fail(502, `Jellyfin couldn’t do that (error ${r.status}).`);
  }
  async function stop({id}, req, me){
    const s = await find(me, id);
    await send(me, `/Sessions/${encodeURIComponent(s.Id)}/Playing/Stop`);
    log(`${new Date().toISOString()} ${me.user} stopped what ${s.UserName || 'someone'} was watching`);
    return {};
  }
  async function message({id, text}, req, me){
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!text) throw new Fail(400, 'Write something first.');
    const s = await find(me, id);
    await send(me, `/Sessions/${encodeURIComponent(s.Id)}/Message`, {Header: `From ${me.name}`, Text: text, TimeoutMs: 10000});
    return {};
  }
  return {list, stop, message};
};
module.exports.playback = playback;
