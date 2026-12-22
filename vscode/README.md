# Nsight Systems Viewer

Windows x64，需完整安装 NVIDIA Nsight Systems。打开可信工作区中的本机 .nsys-rep，或执行命令 “Nsight Systems: 打开报告”。支持时间线、区间统计和双报告对比。SSH 按钮使用本机 OpenSSH，不复用 Remote - SSH 会话。仅打开可信报告。

## Remote - SSH

VS Code Remote - SSH 双击报告默认按主机别名使用本机 OpenSSH 连接并远端解析。别名无法识别时请在 SSH 入口选择已配置的主机。失败不会自动复制。显式选择下载时可通过 VS Code 当前连接复制原报告。
