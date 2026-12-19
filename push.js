// Notifications on phones and computers, through Apple's, Google's, Mozilla's or Microsoft's own service.
// Each message is encrypted for one device (RFC 8291), so those services can't read it, and signed with this app's key (RFC 8292).
const crypto = require('node:crypto');

const from64 = s => Buffer.from(String(s), 'base64url'), hmac = (key, ...parts) => crypto.createHmac('sha256', key).update(Buffer.concat(parts)).digest();
const text = s => Buffer.from(s, 'latin1');

// The only places messages are ever sent, so nobody can use this app to reach other addresses.
const SERVICES = /^https:\/\/(fcm\.googleapis\.com|jmt17\.google\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com)\//;

function newKeys(){
  const k = crypto.createECDH('prime256v1');
  k.generateKeys();
  return {public: k.getPublicKey('base64url'), private: Buffer.concat([Buffer.alloc(32), k.getPrivateKey()]).subarray(-32).toString('base64url')};
}

function encrypt(message, {p256dh, auth}, salt = crypto.randomBytes(16), own = null){
  const theirs = from64(p256dh), k = crypto.createECDH('prime256v1');
  if (own) k.setPrivateKey(own); else k.generateKeys();
  const mine = k.getPublicKey(), secret = hmac(hmac(from64(auth), k.computeSecret(theirs)), text('WebPush: info\0'), theirs, mine, text('\x01')), prk = hmac(salt, secret);
  const cipher = crypto.createCipheriv('aes-128-gcm', hmac(prk, text('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hmac(prk, text('Content-Encoding: nonce\0\x01')).subarray(0, 12));
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, mine.length]), mine, cipher.update(Buffer.concat([Buffer.from(message), text('\x02')])), cipher.final(), cipher.getAuthTag()]);
}

// What a browser hands over when someone turns notifications on, or null if it isn't right.
function cleanDevice(d, only){
  const endpoint = String(d?.endpoint || ''), p256dh = String(d?.keys?.p256dh || ''), auth = String(d?.keys?.auth || '');
  if (endpoint.length > 1000 || !URL.canParse(endpoint) || !(only ? endpoint.startsWith(only) : SERVICES.test(new URL(endpoint).href))) return null;
  if (from64(p256dh).length !== 65 || from64(auth).length !== 16) return null;
  try { encrypt('', {p256dh, auth}); } catch { return null; }
  return {endpoint, p256dh, auth};
}

// keys: this app's own. Answers with the service's status. 404 and 410 mean the device has turned notifications off.
async function send(device, message, keys, topic = ''){
  const pub = from64(keys.public), now = Math.floor(Date.now() / 1000), part = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  const claim = part({typ: 'JWT', alg: 'ES256'}) + '.' + part({aud: new URL(device.endpoint).origin, exp: now + 12 * 3600, sub: 'https://github.com/headyfox/off-the-shelf'});
  const key = crypto.createPrivateKey({format: 'jwk', key: {kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url'), d: keys.private}});
  const signed = claim + '.' + crypto.sign('sha256', Buffer.from(claim), {key, dsaEncoding: 'ieee-p1363'}).toString('base64url');
  const r = await fetch(device.endpoint, {method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), body: encrypt(JSON.stringify(message), device),
    headers: {Authorization: `vapid t=${signed}, k=${keys.public}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(12 * 3600), Urgency: 'high', ...(topic && {Topic: topic})}});
  await r.body?.cancel();
  return r.status;
}

module.exports = {newKeys, encrypt, cleanDevice, send};
