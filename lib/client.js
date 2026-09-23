window.__ModuleLoader__.load({ id: "@zerorigin-studio/dsh-desktop-shell", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
var import_jsx_runtime = require("react/jsx-runtime");
var import_client = require("@deepseek-ai/dsh-client-store");

var SHELL_NS = "shell";
var AUTOSTART_FIELD = "autostart";

var ShellPolicy = class {
  autostart = (0, import_client.createSnapshotStore)(false);
  host;
  /** @param host - durable settings scope owned by this plugin (absent compositions stay process-local). */
  constructor(host) {
    this.host = host;
    if (host !== void 0) {
      host.subscribe(() => { this.adopt(host); });
      this.adopt(host);
    }
  }
  setAutostart(next) {
    if (this.autostart.getSnapshot() === next) return;
    this.autostart.set(next);
    void this.host?.set(AUTOSTART_FIELD, next);
  }
  adopt(host) {
    const section = host.getSnapshot().value;
    if (section === void 0 || this.autostart.getSnapshot() === section.autostart) return;
    this.autostart.set(section.autostart);
  }
};

function ShellToggle({ useAutostart, setAutostart }) {
  const on = useAutostart((value) => value);
  const toggle = () => { setAutostart?.(!on); };
  return (0, import_jsx_runtime.jsxs)("div", { style: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    gap: 16, padding: "12px 0", width: "100%", boxSizing: "border-box"
  }, children: [
    (0, import_jsx_runtime.jsxs)("div", { style: { minWidth: 0 }, children: [
      (0, import_jsx_runtime.jsx)("div", { style: { fontSize: 14, fontWeight: 500, lineHeight: "20px", color: "var(--dsw-alias-label-primary)" }, children: "桌面壳" }),
      (0, import_jsx_runtime.jsx)("div", { style: { fontSize: 12, lineHeight: "18px", marginTop: 2, color: "var(--dsw-alias-label-secondary)" }, children: "开机自启：登录 Windows 后自动启动 DeepSeek Harness 桌面客户端。" })
    ] }),
    (0, import_jsx_runtime.jsx)("button", {
      type: "button", role: "switch", "aria-checked": on, "aria-label": "开机自启",
      onClick: toggle,
      style: {
        width: 36, height: 20, borderRadius: 10, border: "none", cursor: "pointer",
        padding: 0, position: "relative", flexShrink: 0,
        background: on ? "var(--dsw-alias-accent)" : "var(--dsw-alias-fill-2)",
        transition: "background 120ms ease"
      },
      children: (0, import_jsx_runtime.jsx)("span", { style: {
        display: "block", width: 16, height: 16, borderRadius: "50%",
        background: "#fff",
        position: "absolute", top: 2,
        left: on ? 18 : 2, transition: "left 120ms ease"
      } })
    })
  ] });
}

// 两代客户端设置契约并存：
//   0.1.6：inject 'settingsScope' → ctx.settingsScope.bind({ namespace })
//   0.1.7：inject 'configForms'   → ctx.configForms.get(entryId)
// 两者的控制器 API 同构（getSnapshot/subscribe/set/unset），ShellPolicy 原样可用。
//
// 用 ctx.inject([...]) 起子插件做「二选一」等待：cordis 的 ctx.inject 只在依赖
// 就绪时启动回调，因此两个分支里恰好只有一个会跑；把任一服务写进顶层 inject
// 都会让另一版本永远 pending（这就是 0.1.7 下 "waiting for service: settingsScope"
// 的成因，所以顶层 inject 里绝不能出现这两个名字）。
var inject = ["slots"];
function apply(ctx) {
  // 卡片槽位：0.1.6/0.1.7 都叫 plugins.item（0.1.6 的 settings-plugins 与
  // 0.1.7 的 ui-plugin-manager 都从这里取列表）。注册进不存在的槽不报错，
  // 只是不显示，所以槽名这里不需要分支。
  var registerCard = function (policy) {
    ctx.effect(
      () => ctx.slots.inject("plugins.item", function* () {
        yield ctx.slots.register(
          {
            name: "plugins.item",
            key: "dsh-desktop-shell-autostart",
            id: "dsh-desktop-shell-autostart",
            order: 30,
            label: () => "桌面壳",
            inject: () => ({
              hooks: { autostart: policy.autostart },
              setAutostart: (next) => { policy.setAutostart(next); },
            }),
          },
          ShellToggle,
        )
      }),
      "dsh-desktop-shell: plugin settings card",
    );
  };

  // ── 0.1.7+ 分支 ──
  ctx.inject(["configForms"], function (child) {
    var policy = new ShellPolicy(child.configForms.get(SHELL_NS));
    registerCard(policy);
  });

  // ── 0.1.6 分支 ──
  ctx.inject(["settingsScope"], function (child) {
    var policy = new ShellPolicy(child.settingsScope.bind({ namespace: SHELL_NS }));
    registerCard(policy);
  });
}
module.exports = { apply, inject };
return module.exports;
}});