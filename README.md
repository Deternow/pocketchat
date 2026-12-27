# 轻聊 AI · PocketChat

轻聊 AI 是一个可接入自定义 OpenAI 兼容接口的 Android 聊天客户端。应用通过你配置的服务地址调用模型，不内置 API Key，也不提供模型额度。

## 功能

- 多接口来源、模型筛选与切换；支持多会话、历史记录和流式回复。
- Markdown 排版，内置 KaTeX，离线渲染行内和独立数学公式。
- 支持拍照、相册、导入已保存的截图和选择本地文件；图片发送前可裁剪、翻转，不改原图。每轮最多 4 个附件、合计 6 MB；图片和 PDF 支持取决于所选接口与模型。
- 提供 Qwen 和 ChatGPT 联网选项，具体能否联网取决于服务商。仅在响应提供可确认的信息时显示联网证据或引用。
- 回答期间按返回键或 Home 键可退到后台；同一进程内通过 Android 前台服务维持任务。强制停止、划掉任务或系统回收进程仍可能中断。Android 13+ 可授权通知，方便查看进度。

## 安装和配置

若仓库已发布 APK，可在 **Releases → Assets** 下载。最低要求 Android 8.0（API 26）。现有安装与新 APK 必须使用相同签名才能覆盖升级；卸载重装可能丢失本地历史和配置。

打开应用的「设置」，填写服务商提供的接口地址（例如 `https://api.openai.com/v1`）、API Key 和模型 ID。聊天历史和配置保存在设备本地并经 Android Keystore 支持的加密存储保护；发送问题时，所需聊天内容与本轮附件会发送至你配置的服务商。建议使用 HTTPS；不要把真实密钥写进源码、问题反馈或截图。

## 从源码构建

需要 JDK 17 或 21、Android SDK Platform 36 / Build Tools 36.0.0，以及首次下载 Gradle 和构建依赖所需的网络。在 Android Studio 中打开项目根目录并设置 SDK，或在终端设置 `ANDROID_HOME`。项目使用 Gradle Wrapper 8.14.3。

在项目根目录执行（Windows 用 Git Bash）：

```bash
bash ./gradlew assembleDebug
```

生成文件：`app/build/outputs/apk/debug/app-debug.apk`。该命令生成调试签名 APK，不是面向应用商店的正式签名包。

## 自动测试与预览

需要 Node.js 22.22 或更新的受支持版本：

```bash
npm install
npm test
npm run preview:build
```

预览文件在 `outputs/pocketchat-preview.html`。它仅用于查看界面，不会发起模型请求；测试使用模拟接口。Android 真机行为需另外验证。

## 目录和许可

- `app/src/main/java/`：Android 外壳、系统相机接入、后台回答服务与请求桥接。
- `app/src/main/assets/`：聊天界面、样式和前端逻辑；`vendor/` 内含 Marked、DOMPurify、Lucide 和 KaTeX，随附各自的许可声明。
- `gradle/wrapper/`：Gradle Wrapper 配置及引导程序；`tests/`：自动回归测试；`scripts/`：预览和源码打包脚本。

项目代码未附加开源许可证。第三方组件仍适用其各自的许可证。
