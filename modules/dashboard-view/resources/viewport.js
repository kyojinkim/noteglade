// Injected at document start before the untrusted page's own scripts.
// eslint-disable-next-line no-unused-expressions -- The native host appends the bar heights.
(function restrictGuest(top, bottom) {
  'use strict';
  if (window === window.top) return;
  const disable = (object, key) => {
    if (key in object) {
      // Remove the browser's popup function, but leave the name available for
      // dashboard helpers declared as "function open(note)". The original
      // function cannot be restored by deleting this own property.
      const pageHelper = object === window && key === 'open';
      try { Object.defineProperty(object, key, {
        value: undefined, configurable: false, writable: pageHelper, enumerable: pageHelper,
      }); }
      catch { /* The native network rules and response CSP remain in force. */ }
    }
  };
  for (const key of [
    'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport', 'WebTransport',
    'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'XMLHttpRequest', 'fetch', 'open',
  ]) disable(window, key);
  for (const key of ['sendBeacon', 'share', 'serviceWorker', 'mediaDevices']) disable(navigator, key);
  const host = window.parent;
  const edges = { top, bottom };
  const under = { top: true, bottom: true };
  // Reserve the bar heights inside the scrolling document. Its content can then
  // pass behind the title and tab bar, yet its first and last lines stay reachable.
  function reserve() {
    const root = document.documentElement;
    if (!root) return;
    for (const side of ['top', 'bottom']) {
      const size = under[side] ? edges[side] : 0;
      const border = size ? size + 'px solid transparent' : '';
      if (root.dataset['vault' + side] === border) continue;
      root.dataset['vault' + side] = border;
      root.style.setProperty('border-' + side, border, 'important');
      root.style.setProperty('scroll-padding-' + side, size ? size + 'px' : '', 'important');
    }
  }
  function scrollsWithPage(element) {
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(node);
      if (/auto|scroll|hidden/.test(overflowX + overflowY)) return false;
    }
    return true;
  }
  // A page with its own pinned controls, or one that doesn't scroll as a
  // document, must not sit under the app's bars.
  function inspect() {
    const root = document.documentElement;
    const body = document.body;
    if (!root || !body) return;
    const outer = getComputedStyle(root);
    const inner = getComputedStyle(body);
    const locked = outer.overflowY === 'visible' ? inner.overflowY : outer.overflowY;
    if (/hidden|clip/.test(locked)) under.top = under.bottom = false;
    for (const element of body.querySelectorAll('*')) {
      if (!under.top && !under.bottom) break;
      const style = getComputedStyle(element);
      if (style.position === 'fixed' && style.visibility !== 'hidden') {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        if (box.top < edges.top && box.bottom > 0) under.top = false;
        if (box.bottom > innerHeight - edges.bottom && box.top < innerHeight) under.bottom = false;
      } else if (style.position === 'sticky' && scrollsWithPage(element)) {
        if (parseFloat(style.top) < edges.top) under.top = false;
        if (parseFloat(style.bottom) < edges.bottom) under.bottom = false;
      }
    }
    reserve();
    const clear = /^(transparent|rgba\(0, 0, 0, 0\))$/;
    const color = clear.test(outer.backgroundColor) ? inner.backgroundColor : outer.backgroundColor;
    host.postMessage({ channel: 'vault.edges', ...under, color: clear.test(color) ? undefined : color }, '*');
  }
  reserve();
  window.addEventListener('message', event => {
    if (event.source !== host || event.data?.channel !== 'vault.insets') return;
    event.stopImmediatePropagation();
    if (!Number.isFinite(event.data.top) || !Number.isFinite(event.data.bottom)) return;
    edges.top = event.data.top;
    edges.bottom = event.data.bottom;
    reserve();
  });
  // Menus and dialogs can be pinned after loading.
  let timer;
  const watcher = new MutationObserver(() => {
    if (!under.top && !under.bottom) return watcher.disconnect();
    timer ??= setTimeout(() => { timer = undefined; inspect(); }, 200);
  });
  let last = -1;
  function measure() {
    const root = document.documentElement;
    if (!root) return;
    const width = Math.max(root.scrollWidth, document.body?.scrollWidth || 0);
    if (last === width) return;
    last = width;
    if (width > root.clientWidth + 2) host.postMessage({ channel: 'vault.layout', width }, '*');
  }
  window.addEventListener('DOMContentLoaded', () => {
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
    measure();
    inspect();
    watcher.observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'open', 'hidden'],
    });
  }, { once: true });
  window.addEventListener('load', () => { measure(); inspect(); }, { once: true });
  window.addEventListener('resize', measure);
})
