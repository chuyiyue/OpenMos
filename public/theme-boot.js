// 标题字体尽早开始下，缩短 swap 之前那段回退字体的时间。
// 必须写在解析阶段：同步脚本里的 document.write 会插进当前 head。
if (document.readyState === "loading") {
  document.write(
    '<link rel="preload" href="/fonts/newsreader-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>' +
    '<link rel="preload" href="/fonts/noto-serif-sc-400.woff2" as="font" type="font/woff2" crossorigin>'
  );
}

// 首屏前定主题，避免样式表加载后再跳色。
// 现行键 openmos-theme：light / dark / system。
// 旧键 hivemos-theme，以及 auto / os 这类「跟随系统」旧值，迁到现行键。
// 已经存过的浅色、深色原样保留。
(function () {
  var KEY = "openmos-theme";
  var LEGACY = ["hivemos-theme"];

  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (error) {
      // 无存储时只在这次浏览里用这个主题
    }
  }

  function normalize(value) {
    var text = String(value || "").trim().toLowerCase();
    if (text === "light" || text === "dark" || text === "system") return text;
    if (text === "auto" || text === "os" || text === "follow" || text === "default") return "system";
    return "";
  }

  var raw = read(KEY);
  var theme = normalize(raw);
  if (!theme) {
    for (var i = 0; i < LEGACY.length; i++) {
      var legacy = normalize(read(LEGACY[i]));
      if (!legacy) continue;
      theme = legacy;
      write(KEY, theme);
      break;
    }
  } else if (raw !== theme) {
    write(KEY, theme);
  }
  document.documentElement.setAttribute("data-theme", theme || "light");
})();

// AI 入口可见性缓存首帧定，避免骨架闪现/迟到（服务端确认后回写）。
(function () {
  try {
    var v = JSON.parse(localStorage.getItem("openmos-ai-visible") || "null");
    if (v) {
      var mobile = window.matchMedia("(max-width: 639px)").matches;
      if ((mobile ? v.mobile : v.desktop) === false) document.documentElement.setAttribute("data-ai-off", "1");
    }
  } catch (error) {}
})();
