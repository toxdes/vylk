// The first script of a release page: it loads the app's bundle and shows how far that is.
// `data-bundle` is the bundle's address and `data-size` its length in bytes.
(function () {
  'use strict';

  const {bundle, size} = document.currentScript.dataset;
  const bar = document.querySelector('#boot-progress');

  function start() {
    const script = document.createElement('script');
    script.src = bundle;
    document.body.append(script);
  }

  // Reads the bundle into the browser's cache, from which start() then takes it.
  async function download() {
    const response = await fetch(bundle);
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    let received = 0;
    bar.dataset.loading = '';
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return;
      received += value.length;
      bar.style.setProperty('--progress', String(Math.min(1, received / size)));
    }
  }

  // With a service worker, the bundle is already on the device.
  if (navigator.serviceWorker?.controller) start();
  else
    download()
      .catch(() => {})
      .finally(start);
})();
