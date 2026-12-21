# Nsight Systems Viewer

Windows x64，需完整安装 NVIDIA Nsight Systems。打开可信工作区中的本机 .nsys-rep，或执行命令 “Nsight Systems: 打开报告”。支持时间线、区间统计和双报告对比。SSH 按钮使用本机 OpenSSH，不复用 Remote - SSH 会话。仅打开可信报告。

## Remote - SSH

在 VS Code 本机端安装 VSIX，连接 Remote - SSH 后，在可信工作区的资源管理器里双击 .nsys-rep 即可加载。插件通过当前连接将完整报告复制到 Windows 临时目录，校验后用本机 Nsight Systems 解析，关闭标签页后清理临时副本。请预留报告和 SQLite 缓存所需的磁盘空间。若报告不能下载，请勿双击，改用命令面板打开插件，点 SSH 并选择「远端解析」，该模式使用独立的本机 OpenSSH。
