// This device: installing the app, and turning notifications on and off. Used by the picker and by Settings.
const device = {
  iPhone: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  installed: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  framed: window.top !== window,
  install: null,                              // Android and computers offer this when the app can be installed
  ready: null,

  start(onMessage){
    if (!isSecureContext || !('serviceWorker' in navigator)) return;
    this.ready = navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).catch(() => null);
    navigator.serviceWorker.addEventListener('message', e => onMessage(e.data));
  },

  // on, off, blocked, or why it can't be turned on here: framed, insecure, install (an iPhone needs the app on its Home Screen first), unsupported
  state(){
    if (this.framed) return 'framed';
    if (!isSecureContext) return 'insecure';
    if (this.iPhone && !this.installed) return 'install';
    if (!('PushManager' in window) || !('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
    if (Notification.permission === 'denied') return 'blocked';
    return Notification.permission === 'granted' && store.get('notify') ? 'on' : 'off';
  },

  // Has to come straight from a tap, or phones refuse to ask.
  async turnOn(key){
    if (await Notification.requestPermission() !== 'granted') return false;
    await this.subscribe(key, true);
    return true;
  },
  async subscribe(key, fresh){
    const reg = await this.ready;
    if (!reg) throw new Error('This browser couldn’t start notifications. Reload the page and try again.');
    let sub = await reg.pushManager.getSubscription();
    if (sub && (fresh || !this.sameKey(sub, key))) { await sub.unsubscribe(); sub = null; }
    const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    sub ||= await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: bytes}).catch(() => { throw new Error('This browser’s notification service didn’t answer. Check the internet connection and try again.'); });
    await api('/notify/on', {device: sub.toJSON()});
    store.set('notify', sub.endpoint);
  },
  // False if notifications were turned on for another container that used to be at this address.
  sameKey(sub, key){
    const used = sub.options?.applicationServerKey;
    return !used || btoa(String.fromCharCode(...new Uint8Array(used))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === key;
  },
  async turnOff(){
    store.set('notify', '');
    await api('/notify/off', {});
    await (await (await this.ready)?.pushManager.getSubscription())?.unsubscribe();
  },

  // After signing in again, or if the browser changed the address it's reached at, the server needs to hear about it.
  async keepOn(app){
    if (this.state() !== 'on') return;
    const sub = await (await this.ready)?.pushManager.getSubscription();
    if (!app.notify || sub?.endpoint !== store.get('notify') || !this.sameKey(sub, app.notifyKey)) await this.subscribe(app.notifyKey);
  },
};
addEventListener('beforeinstallprompt', e => { e.preventDefault(); device.install = e; dispatchEvent(new Event('installable')); });
