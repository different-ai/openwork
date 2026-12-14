// Native menus run outside the renderer. Only the locale crosses the IPC boundary.
let chinese = false;

export function setMenuLanguage(language) {
  const next = language === "zh";
  if (next === chinese) return false;
  chinese = next;
  return true;
}

export function menuLabel(english, simplifiedChinese) {
  return chinese ? simplifiedChinese : english;
}

const roleLabels = {
  reload: "重新加载", forceReload: "强制重新加载", toggleDevTools: "切换开发者工具",
  undo: "撤销", redo: "重做", cut: "剪切", copy: "复制", paste: "粘贴",
  pasteAndMatchStyle: "粘贴并匹配样式", delete: "删除", selectAll: "全选",
  togglefullscreen: "切换全屏", minimize: "最小化", zoom: "缩放",
  front: "全部置于顶层", window: "窗口", help: "帮助", services: "服务",
  hideOthers: "隐藏其他应用", unhide: "全部显示", startSpeaking: "开始朗读", stopSpeaking: "停止朗读",
};

export function menuRole(role) {
  return chinese && roleLabels[role] ? { role, label: roleLabels[role] } : { role };
}
