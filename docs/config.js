// Runtime config: the static frontend (GitHub Pages) talks to the API on violet
// through Tailscale Funnel. Local preview can override with ?api=... or
// localStorage.setItem('setroom_api', 'http://127.0.0.1:8790').
(function () {
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var api = local ? 'http://127.0.0.1:8790' : 'https://violet.tail4acde8.ts.net:10000/setroom';
  try {
    api = new URLSearchParams(location.search).get('api') || localStorage.getItem('setroom_api') || api;
  } catch (e) {}
  window.SETROOM_CONFIG = { apiBase: api };
})();
