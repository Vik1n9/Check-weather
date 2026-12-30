// Two public Taoyuan City cameras beside MetroWalk: south above, north below.
const STREAMS = "https://cctvtraffic.tycg.gov.tw/hls/nvr6";
const CAMERAS = [
  { id: "south", url: `${STREAMS}/camera355/live.m3u8` }, // 南側路口, 內定七街，往北拍
  { id: "north", url: `${STREAMS}/camera356/live.m3u8` }, // 北側路口, 往南拍
];

const HLS_SRC = "https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.light.min.js";
const HLS_SRI = "sha384-/BeMujhYypqhHfF/9NoUd/mu4azOqthJxhAorPzxz/v+J/NBslwnsuXAKDjKNGMv";

const WATCH_MS = 5_000;
const STALL_MS = 30_000; // a segment lasts about 6 s, so this is a real stop

const $ = (id) => document.getElementById(id);

function loadScript(src, integrity) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    if (integrity) Object.assign(script, { integrity, crossOrigin: "anonymous" });
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error(`${new URL(src).host} did not load`));
    };
    document.head.append(script);
  });
}

let hlsScript = null;

function setState(camera, state, text) {
  const el = $(`${camera.id}State`);
  if (!el) return;
  el.dataset.state = state;
  el.textContent = text;
}

async function connect(camera) {
  const video = $(camera.id);
  if (!video) return;
  camera.hls?.destroy();
  camera.hls = null;
  camera.movedAt = Date.now();
  camera.position = -1;
  const attempt = camera.attempt = (camera.attempt ?? 0) + 1;
  setState(camera, "loading", "連線中…");
  if (!window.Hls) {
    hlsScript ??= loadScript(HLS_SRC, HLS_SRI);
    await hlsScript.catch(() => { hlsScript = null; }); // the next attempt loads it again
    if (attempt !== camera.attempt) return; // a later attempt took over meanwhile
  }
  if (window.Hls?.isSupported()) {
    const Hls = window.Hls;
    camera.hls = new Hls({ backBufferLength: 30 });
    camera.hls.loadSource(camera.url);
    camera.hls.attachMedia(video);
  } else {
    video.src = camera.url; // Safari plays HLS itself
  }
  video.play().catch(() => {}); // the watch below reports a video that does not run
}

// "Live" means that the picture moves, not that a connection was once made.
function watch(camera) {
  if (document.hidden) { // browsers may pause a hidden video
    camera.movedAt = Date.now();
    return;
  }
  const video = $(camera.id);
  if (!video) return;
  if (video.currentTime !== camera.position && video.readyState >= 2) {
    const started = camera.position >= 0;
    camera.position = video.currentTime;
    camera.movedAt = Date.now();
    if (started) setState(camera, "live", "即時播放中");
  } else if (Date.now() - camera.movedAt > STALL_MS) {
    setState(camera, "down", "影像中斷，自動重試中");
    connect(camera);
  } else if (video.paused) {
    video.play().catch(() => {});
  }
}

for (const camera of CAMERAS) connect(camera);
setInterval(() => {
  for (const camera of CAMERAS) watch(camera);
}, WATCH_MS);
