'use strict';

/**
 * Hidden capture page.
 *
 * Runs inside a hidden BrowserWindow. Uses getDisplayMedia (Chromium's screen
 * capture pipeline, the same one used for video calls) to pull frames from the
 * selected display at up to 60 fps, draws them to a canvas at the target
 * resolution and sends JPEG frames to the main process, which fans them out to
 * the phone browsers over WebSocket. Much faster than calling
 * desktopCapturer.getSources() in a loop from the main process.
 */
(function () {
  var api = window.captureApi;
  if (!api) return;

  var video = null;
  var stream = null;
  var canvas = null;
  var ctx = null;
  var timer = null;
  var encoding = false;
  var started = false;
  var currentDisplayId = null;
  var gen = 0;
  var cfg = { displayId: null, maxWidth: 1280, quality: 72, fps: 10 };
  var lastSentAt = 0;
  var restartTimer = null;

  function stopStream() {
    if (timer) { clearInterval(timer); timer = null; }
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (stream) {
      var tracks = stream.getTracks();
      for (var i = 0; i < tracks.length; i++) {
        try { tracks[i].stop(); } catch (err) { /* ignore */ }
      }
      stream = null;
    }
    if (video) {
      try { video.pause(); } catch (err) { /* ignore */ }
      try { video.srcObject = null; } catch (err) { /* ignore */ }
    }
    encoding = false;
  }

  function targetInterval() {
    var fps = Number(cfg.fps) || 10;
    fps = Math.max(1, Math.min(60, fps));
    return Math.max(8, Math.round(1000 / fps));
  }

  function schedule() {
    if (timer) { clearInterval(timer); timer = null; }
    if (!started || !stream) return;
    timer = setInterval(tick, targetInterval());
  }

  function tick() {
    if (encoding || !video || !stream || !video.videoWidth || !video.videoHeight) return;
    var myGen = gen;
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    var maxW = Math.max(160, Number(cfg.maxWidth) || 1280);
    var ratio = Math.min(1, maxW / vw);
    var w = Math.max(2, Math.round(vw * ratio));
    var h = Math.max(2, Math.round(vh * ratio));
    if (!canvas) canvas = document.createElement('canvas');
    if (!ctx) ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    encoding = true;
    try {
      ctx.drawImage(video, 0, 0, w, h);
    } catch (err) {
      encoding = false;
      return;
    }
    var quality = Math.max(0.3, Math.min(0.95, (Number(cfg.quality) || 72) / 100));
    var done = function (blob) {
      encoding = false;
      if (!blob || myGen !== gen || !stream) return;
      blob.arrayBuffer().then(function (ab) {
        if (myGen !== gen || !stream) return;
        lastSentAt = Date.now();
        try { api.sendFrame(new Uint8Array(ab), w, h); } catch (err) { /* ignore */ }
      }).catch(function () { /* ignore */ });
    };
    try {
      canvas.toBlob(done, 'image/jpeg', quality);
    } catch (err) {
      encoding = false;
    }
  }

  function waitForDimensions(myGen) {
    if (myGen !== gen) return;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setTimeout(function () { waitForDimensions(myGen); }, 50);
      return;
    }
    schedule();
  }

  function startStream(displayId) {
    stopStream();
    var myGen = ++gen;
    started = true;
    currentDisplayId = displayId;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      api.error('当前环境不支持屏幕捕获');
      return;
    }
    var constraints = {
      audio: false,
      video: {
        frameRate: { ideal: 60, max: 60 },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      }
    };
    navigator.mediaDevices.getDisplayMedia(constraints).then(function (s) {
      if (myGen !== gen) {
        var tracks = s.getTracks();
        for (var i = 0; i < tracks.length; i++) {
          try { tracks[i].stop(); } catch (err) { /* ignore */ }
        }
        return;
      }
      stream = s;
      var track = s.getVideoTracks()[0];
      if (track) {
        track.onended = function () {
          if (myGen !== gen) return;
          stopStream();
          restartTimer = setTimeout(function () {
            restartTimer = null;
            startStream(cfg.displayId);
          }, 400);
        };
      }
      if (!video) {
        video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.setAttribute('playsinline', '');
        document.body.appendChild(video);
      }
      video.srcObject = s;
      try {
        var p = video.play();
        if (p && p.catch) p.catch(function () { /* ignore */ });
      } catch (err) { /* ignore */ }
      waitForDimensions(myGen);
    }).catch(function (err) {
      if (myGen !== gen) return;
      started = false;
      api.error('屏幕捕获失败：' + ((err && err.message) || err));
    });
  }

  api.onConfig(function (next) {
    cfg = Object.assign({}, cfg, next || {});
    if (!started || String(cfg.displayId) !== String(currentDisplayId)) {
      startStream(cfg.displayId);
    } else if (stream) {
      schedule();
    }
  });

  api.ready();
})();
