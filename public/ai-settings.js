// 系统设置「AI 功能」页：统一配置（助手与全项目 AI 用途共用）+ 用量。
// 保存当场校验由服务端试调用完成，通不过不落库。
(function () {
  var C = window.HiveCommon;
  var panel = document.getElementById("ai-panel");
  if (!C || !panel) return;
  var host = panel.querySelector(".settings-section-content");
  if (!host) return;

  var PURPOSE_LABELS = {
    assistant: "助手",
    memory_split: "记忆拆分/打标",
    memory_summary: "记忆摘要",
    tag_merge: "标签合并",
    mcp_tag: "MCP 打标",
    probe: "校验",
  };

  host.innerHTML =
    '<form class="ai-settings-form" data-ai-form>' +
    '<div class="ai-settings-row"><span>启用</span>' +
    '<button type="button" class="switch" role="switch" aria-checked="true" data-ai-enabled aria-label="启用"><span class="switch-knob"></span></button></div>' +
    '<div class="ai-settings-row"><span>AI 助手入口（桌面）</span>' +
    '<button type="button" class="switch" role="switch" aria-checked="true" data-ai-fab-desktop aria-label="AI 助手入口桌面"><span class="switch-knob"></span></button></div>' +
    '<div class="ai-settings-row"><span>AI 助手入口（移动）</span>' +
    '<button type="button" class="switch" role="switch" aria-checked="true" data-ai-fab-mobile aria-label="AI 助手入口移动"><span class="switch-knob"></span></button></div>' +
    '<label>来源<select data-ai-source>' +
    '<option value="workers">Workers AI</option>' +
    '<option value="custom">自定义 API</option>' +
    "</select></label>" +
    '<div data-ai-custom hidden>' +
    '<label>地址<input data-ai-base-url type="url" placeholder="https://api.example.com/v1" autocomplete="off"></label>' +
    '<label>密钥<span class="ai-key-row"><input data-secret-input data-ai-api-key type="text" autocomplete="off" spellcheck="false">' +
    '<button type="button" class="secondary" data-ai-copy-key>复制</button></span></label>' +
    "</div>" +
    '<label data-ai-model-select-row>模型<select data-ai-model-select></select></label>' +
    '<label data-ai-model-row hidden>模型<input data-ai-model type="text" autocomplete="off" spellcheck="false"></label>' +
    '<details class="ai-advanced"><summary>高级</summary><div class="ai-advanced-body">' +
    '<label>温度<input data-ai-temperature type="number" min="0" max="2" step="0.1"></label>' +
    '<label>输出上限<input data-ai-max-tokens type="number" min="64" max="32768" step="1"></label>' +
    '<label>每日上限（0 不限）<input data-ai-daily-limit type="number" min="0" step="1000"></label>' +
    "</div></details>" +
    '<label>助手提示词<textarea data-ai-prompt rows="14" spellcheck="false"></textarea></label>' +
    '<p class="subtle">工具清单、操作边界与当前状态由系统自动附加，改这里只改面板说明部分</p>' +
    '<div class="ai-settings-actions"><button type="submit" data-ai-save>保存</button>' +
    '<button type="button" class="secondary" data-ai-prompt-reset>恢复默认</button></div>' +
    "</form>" +

    '<div data-ai-usage><span class="subtle">加载中</span></div>';

  var form = host.querySelector("[data-ai-form]");
  var enabledBtn = host.querySelector("[data-ai-enabled]");
  var fabDesktopBtn = host.querySelector("[data-ai-fab-desktop]");
  var fabMobileBtn = host.querySelector("[data-ai-fab-mobile]");
  var promptEl = host.querySelector("[data-ai-prompt]");
  var defaultPrompt = "";
  var sourceEl = host.querySelector("[data-ai-source]");
  var customEl = host.querySelector("[data-ai-custom]");
  var baseUrlEl = host.querySelector("[data-ai-base-url]");
  var apiKeyEl = host.querySelector("[data-ai-api-key]");
  var modelEl = host.querySelector("[data-ai-model]");
  var modelSelectEl = host.querySelector("[data-ai-model-select]");
  var modelSelectRow = host.querySelector("[data-ai-model-select-row]");
  var modelRow = host.querySelector("[data-ai-model-row]");
  var WORKERS_MODELS = [
    "@cf/google/gemma-4-26b-a4b-it",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "@cf/meta/llama-4-scout-17b-16e-instruct",
    "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
    "@cf/openai/gpt-oss-120b",
    "@cf/openai/gpt-oss-20b",
    "@cf/qwen/qwen3-30b-a3b-fp8",
    "@cf/zai-org/glm-5.3",
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
  ];
  WORKERS_MODELS.forEach(function (id) {
    var opt = document.createElement("option");
    opt.value = id; opt.textContent = id.replace("@cf/", "");
    modelSelectEl.appendChild(opt);
  });
  function currentModel() {
    return sourceEl.value === "custom" ? modelEl.value.trim() : modelSelectEl.value;
  }
  function setModel(value) {
    modelEl.value = value || "";
    if (value && WORKERS_MODELS.indexOf(value) < 0) {
      var opt = document.createElement("option");
      opt.value = value; opt.textContent = value.replace("@cf/", "");
      modelSelectEl.appendChild(opt);
    }
    modelSelectEl.value = value || WORKERS_MODELS[0];
  }
  var temperatureEl = host.querySelector("[data-ai-temperature]");
  var maxTokensEl = host.querySelector("[data-ai-max-tokens]");
  var dailyLimitEl = host.querySelector("[data-ai-daily-limit]");
  var usageEl = host.querySelector("[data-ai-usage]");

  function syncSource() {
    customEl.hidden = sourceEl.value !== "custom";
    modelSelectRow.hidden = sourceEl.value === "custom";
    modelRow.hidden = sourceEl.value !== "custom";
  }
  sourceEl.addEventListener("change", syncSource);
  enabledBtn.addEventListener("click", function () {
    enabledBtn.setAttribute("aria-checked", enabledBtn.getAttribute("aria-checked") === "true" ? "false" : "true");
  });
  [fabDesktopBtn, fabMobileBtn].forEach(function (btn) {
    btn.addEventListener("click", function () {
      btn.setAttribute("aria-checked", btn.getAttribute("aria-checked") === "true" ? "false" : "true");
    });
  });
  host.querySelector("[data-ai-prompt-reset]").addEventListener("click", function () {
    promptEl.value = defaultPrompt;
    C.toast("已恢复默认，保存后生效");
  });
  host.querySelector("[data-ai-copy-key]").addEventListener("click", function () {
    C.copyText(apiKeyEl.value).then(function () { C.toast("已复制"); });
  });

  function renderUsage(rows) {
    if (!rows.length) {
      usageEl.innerHTML = '<span class="subtle">暂无用量</span>';
      return;
    }
    var html = '<table class="ai-usage-table"><thead><tr><th>日期</th><th>用途</th><th>次数</th><th>Token</th></tr></thead><tbody>';
    rows.forEach(function (row) {
      html +=
        "<tr><td>" + C.escapeHtml(row.day) + "</td><td>" +
        C.escapeHtml(PURPOSE_LABELS[row.purpose] || row.purpose) + "</td><td>" +
        row.calls + "</td><td>" + (row.prompt_tokens + row.completion_tokens) + "</td></tr>";
    });
    usageEl.innerHTML = html + "</tbody></table>";
  }

  function load() {
    C.api("GET", "/api/ai/config").then(function (result) {
      var config = result.data && result.data.config;
      if (!config) return;
      enabledBtn.setAttribute("aria-checked", config.enabled ? "true" : "false");
      fabDesktopBtn.setAttribute("aria-checked", (config.assistant_visible_desktop === undefined ? config.assistant_visible : config.assistant_visible_desktop) === false ? "false" : "true");
      fabMobileBtn.setAttribute("aria-checked", (config.assistant_visible_mobile === undefined ? config.assistant_visible : config.assistant_visible_mobile) === false ? "false" : "true");
      defaultPrompt = config.default_prompt || "";
      promptEl.value = config.assistant_prompt || defaultPrompt;
      sourceEl.value = config.source;
      baseUrlEl.value = config.base_url || "";
      apiKeyEl.value = config.api_key || "";
      setModel(config.model || "");
      temperatureEl.value = config.temperature;
      maxTokensEl.value = config.max_tokens;
      dailyLimitEl.value = config.daily_token_limit;
      syncSource();
    });
    C.api("GET", "/api/ai/usage").then(function (result) {
      renderUsage((result.data && result.data.usage) || []);
    });
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var saveBtn = host.querySelector("[data-ai-save]");
    saveBtn.disabled = true;
    saveBtn.textContent = "校验中";
    C.api("PUT", "/api/ai/config", {
      enabled: enabledBtn.getAttribute("aria-checked") === "true",
      assistant_visible_desktop: fabDesktopBtn.getAttribute("aria-checked") === "true",
      assistant_visible_mobile: fabMobileBtn.getAttribute("aria-checked") === "true",
      assistant_prompt: promptEl.value.trim() === defaultPrompt.trim() ? "" : promptEl.value,
      source: sourceEl.value,
      base_url: baseUrlEl.value.trim(),
      api_key: apiKeyEl.value.trim(),
      model: currentModel(),
      temperature: Number(temperatureEl.value),
      max_tokens: Number(maxTokensEl.value),
      daily_token_limit: Number(dailyLimitEl.value),
    }, { timeoutMs: 90000 }).then(
      function (result) {
        saveBtn.disabled = false;
        saveBtn.textContent = "保存";
        if (result.data && result.data.ok) {
          C.toast("已保存");
          window.dispatchEvent(new Event("openmos:ai-assistant-changed"));
          load();
        } else {
          C.toast((result.data && result.data.error) || "AI 设置没有保存成功，请重试", "danger");
        }
      },
      function () {
        saveBtn.disabled = false;
        saveBtn.textContent = "保存";
        C.toast("AI 设置没有保存成功：网络异常", "danger");
      },
    );
  });

  load();
})();
