# Window Gestures GNOME 50 修正版 V12

基于 V11，仅修复日志已经确认的 GNOME 50 API 错误，不改动三指、四指移动、吸附和调整大小逻辑。

## 修复

- 将已经从 GNOME Shell 49 移除的 `Meta.Rectangle` 改为 `Mtk.Rectangle`。
  该错误会在最大化预览阶段抛出异常，导致动作 24 在执行最大化之前被中断。
- 将 `Meta.Window.unmaximize(Meta.MaximizeFlags.BOTH)` 改为 GNOME 50 的 `unmaximize()` 无参数调用。
- 更新版本和日志标记为 V12。

## 诊断结论

用户日志中的核心错误为：

```text
Window Gestures: action 24 failed TypeError: Rectangle is not a constructor
```

调用栈指向 `_showPreview()`。因此手势已被识别，失败发生在显示最大化预览时，不是最大化 API 本身未执行。
