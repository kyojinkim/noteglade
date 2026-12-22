// Installed only in the main frame's isolated content world. No document data is code.
// eslint-disable-next-line no-unused-expressions -- The native host appends the invocation and private capability.
(function mount(capability, initialFit, initialTop, initialBottom) {
  'use strict';
  const channel = 'baalda.dashboard.v1';
  const methods = new Set([
    'vault.info', 'vault.stats', 'notes.read', 'notes.list', 'notes.meta', 'notes.search',
    'notes.backlinks', 'graph.edges', 'tags.list', 'properties.keys', 'properties.values',
    'state.get', 'state.set', 'app.open', 'app.openExternal',
  ]);
  const pending = new Set();
  const encoder = new TextEncoder();
  const frame = () => document.getElementById('page');
  let fit = initialFit;
  let verified = false;
  let natural = 0;
  let scheduled = false;
  // The page scrolls behind the title and tab bar unless it pins its own
  // controls there. Those pages are placed between the bars instead.
  let top = initialTop;
  let bottom = initialBottom;
  const under = { top: true, bottom: true };
  let sent = top + ',' + bottom;
  function layout() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      const child = frame();
      if (!child) return;
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      if (!width || !height) return;
      const scale = fit && natural > width ? width / natural : 1;
      const before = under.top ? 0 : top;
      const after = under.bottom ? 0 : bottom;
      child.style.top = before + 'px';
      child.style.width = Math.ceil(width / scale) + 'px';
      child.style.height = Math.ceil(Math.max(1, height - before - after) / scale) + 'px';
      child.style.transform = 'scale(' + scale + ')';
      const edges = { top: top / scale, bottom: bottom / scale };
      const key = edges.top + ',' + edges.bottom;
      if (verified && sent !== key) {
        sent = key;
        child.contentWindow.postMessage({ channel: 'vault.insets', ...edges }, '*');
      }
    });
  }
  window.setVaultFit = enabled => { fit = enabled; layout(); };
  window.setVaultInsets = (before, after) => { top = before; bottom = after; layout(); };
  window.addEventListener('resize', layout);
  window.addEventListener('DOMContentLoaded', layout);
  window.addEventListener('message', async event => {
    const child = frame();
    if (!child || !event.isTrusted || event.source !== child.contentWindow || event.origin !== 'null') return;
    const data = event.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (!verified) {
      if (data.channel !== 'vault.check' || data.safe !== true) return;
      try {
        const page = await window.webkit.messageHandlers.vaultRelay.postMessage({ capability, check: true });
        if (child !== frame() || child.contentWindow !== event.source) return;
        verified = true;
        child.src = page;
      } catch { /* The native probe deadline closes this view. */ }
      return;
    }
    if (data.channel === 'vault.layout' && Number.isFinite(data.width)) {
      // Width hints never reach the native bridge.
      natural = Math.max(0, Math.min(Math.ceil(data.width), 8192));
      layout();
      return;
    }
    if (data.channel === 'vault.edges') {
      under.top = data.top === true;
      under.bottom = data.bottom === true;
      if (typeof data.color === 'string' && /^rgba?\([\d., ]{5,40}\)$/.test(data.color)) {
        document.body.style.backgroundColor = data.color;
      }
      // The document may have started with insets from before a rotation.
      sent = undefined;
      layout();
      return;
    }
    if (data.channel !== channel || typeof data.id !== 'string' ||
        !/^[A-Za-z0-9_.:-]{1,80}$/.test(data.id) || pending.has(data.id)) return;
    const { id, method } = data;
    function publish(message) {
      if (child === frame() && child.contentWindow === event.source) {
        event.source.postMessage({ channel, id, ...message }, '*');
      }
    }
    if (!methods.has(method)) return publish({ error: 'Unsupported dashboard method.' });
    if (pending.size >= 36) return publish({ error: 'Dashboard is busy.' });
    let request;
    try {
      request = JSON.stringify(data);
      if (request.length > 65536 || encoder.encode(request).length > 65536) {
        return publish({ error: 'Dashboard request is too large.' });
      }
    } catch {
      return publish({ error: 'Invalid dashboard request.' });
    }
    pending.add(id);
    try {
      const json = await window.webkit.messageHandlers.vaultRelay.postMessage({ capability, request });
      publish(JSON.parse(json));
    } catch {
      publish({ error: 'The dashboard is unavailable.' });
    } finally {
      pending.delete(id);
    }
  });
})
