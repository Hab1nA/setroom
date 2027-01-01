// Runtime config: the static frontend (GitHub Pages) talks to the API on violet
// through Tailscale Funnel. A custom ?api= / localStorage override is only
// honoured on localhost (dev preview); production never redirects credentials
// to another origin.
(function () {
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var api = local ? 'http://127.0.0.1:8790' : 'https://violet.tail4acde8.ts.net:10000/setroom';
  if (local) {
    try {
      var override = new URLSearchParams(location.search).get('api') || localStorage.getItem('setroom_api');
      if (override && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(override)) api = override;
    } catch (e) {}
  }
  window.SETROOM_CONFIG = { apiBase: api };
})();
