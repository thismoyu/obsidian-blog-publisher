# Moyu Blog Publisher

在 Obsidian 里写作时，将图片保存在本地附件目录。点击发布后，插件把当前文章引用的图片上传到图床，再把文章提交到 GitHub。首次发布前会预览变更，远程内容核对通过后才回写本地链接。

## 安装

需要 Obsidian 1.11.4 或更高版本。日常使用无需 Node.js 或 npm。

将构建好的 `main.js`、`manifest.json`、`styles.css` 和 `THIRD-PARTY-LICENSES.txt` 放进笔记库的 `.obsidian/plugins/thismoyu-blog-publisher/`，然后在第三方插件列表启用 **Moyu Blog Publisher**。从源码安装可使用下方的[本地安装命令](#开发与本地安装)。

使用 Git 同步笔记时，请在插件目录的 `.gitignore` 中排除 `github-token.json` 和 `state*.json`。本地安装命令会在该文件缺失时创建它。

### 从本地旧版升级

从 1.2.0 开始，插件 ID 为 `thismoyu-blog-publisher`。社区目录中的 [Blog Publisher](https://community.obsidian.md/plugins/blog-publisher) 属于另一位作者。请从本仓库更新。

1. 退出 Obsidian。确认旧目录 `blog-publisher` 内的清单作者为 `Vault Tools` 且是本项目的旧版本。将整个目录改名为 `thismoyu-blog-publisher`，保留配置和发布记录。若两个目录同时存在，先核对来源，避免覆盖。
2. 运行[本地安装命令](#开发与本地安装)，重启 Obsidian 并启用 **Moyu Blog Publisher**。
3. 将 Commander 和快捷键中的旧命令前缀改为 `thismoyu-blog-publisher:`。例如发布按钮绑定 `thismoyu-blog-publisher:publish-current`。原「笔记助手」的草稿命令现为 `thismoyu-blog-publisher:prepare-draft`，可停用旧助手。

## 从笔记到草稿

在普通笔记里运行 **Moyu Blog Publisher → 转为博客草稿**。命令只在本地补齐缺少的标题、日期、标签、网址短名、分类和摘要。默认标题取文件名，日期取文件创建日期，`slug` 使用时间戳，`categories` 默认为「技术」。可在文件属性中调整。

默认草稿属性为 `draft: true` 和 `publish: false`。已勾选发布许可的笔记会跳过。命令使用设置中指定的字段名，保留原文、标签和写作进度，不上传图片或发布。定稿后再取消勾选草稿并勾选发布许可。

## 首次使用

1. 重新加载 Obsidian，打开 **设置 → Moyu Blog Publisher → 图床管理**。
2. 编辑默认的 CloudFlare-ImgBed 配置，或新增 **通用 HTTP**、**Cloudflare R2**、**S3 兼容存储**。按需填写地址和认证信息，点击 **保存凭据**。
3. 通用 HTTP 可用 **本地试解析** 检查返回值，R2 和 S3 可用 **预览地址** 离线核对路径。所有图床均可 **测试上传**，确认后会发送一张 1 像素 PNG，图片会留在选定图床上。切换图床时，在新配置上点击 **设为默认**。
4. 在 **发布与 GitHub** 中填写仓库所有者、仓库名、分支和 GitHub Token，点击 **保存 Token**。**验证连接** 只读检查远程仓库、分支和相关资源的可访问性。实际写权限、合并规则和博客构建结果在发布时才能确认。
5. 给允许发布的笔记设置布尔属性 `publish: true`。如果有 `draft` 字段，请设为 `false`。命令面板中的 **Moyu Blog Publisher → 预览当前文章（离线）** 可以在不联网、不读取任何密钥的情况下检查文章。

默认发布到 `main` 分支的 `content/posts/原文件名.md`。`slug` 留给博客系统决定网址。没有本地图片时，图床配置可留空。

## 点击 Publish 后

- 先检查当前笔记、远程文件和权限。首次遇到已有同名文章会请求确认。使用当前文件版本创建或更新 PR，默认尝试自动合并。
- 只上传当前笔记实际引用的图片。支持 Markdown、Obsidian 双链图片和 `cover`、`thumbnail` 单行属性。请把需要上传的图片放在允许的附件目录中。其他笔记、动态查询和非图片附件不会被连带发布。
- 复用同一配置下已验证的上传结果。已有外链保持不变。图床返回的地址需要公开可读并长期有效。
- 确认远端分支文件与生成的文章一致后回写本地链接。默认不等待站点上线。需要等 GitHub Actions 时，填写部署工作流的文件名或 ID，待工作流成功后再次从发布记录继续。
- 默认将无其他引用且与远程文件逐字节一致的原图移入库内回收站。共享图片、图床重新编码的图片和无法确认引用的文件会保留。可在 **本地附件** 关闭自动回收。
- 本地文件被改动时会停止覆盖。网络异常、PR 未合并或部署未完成时，先核对远端，再从 **发布记录与继续处理** 重新预览。已上传的图片可能仍在图床上。

## 图床与凭据

- GitHub Token 单独保存在笔记库插件目录的 `github-token.json`。打开设置或离线预览时不会读取 Token。要更新凭据，请在 **发布与 GitHub** 输入新值，点击 **保存 Token**，再按需点击 **验证连接**。仅通过 Git 同步笔记时，其他设备需要单独配置。
- 图床认证独立使用 Obsidian 密钥存储。附加请求头、查询参数和表单字段仅供非敏感值使用。请勿在图床地址或这些字段中填写密钥。
- **CloudFlare-ImgBed** 填写站点地址，按需选择[认证方式](https://cfbed.sanyue.de/api/)、上传渠道和目录。插件自动补全 `/upload` 并从响应中读取链接。展开 **更多上传选项** 可指定同类渠道的名称、更改文件命名或优先使用 `publicUrl`。使用 Telegram 或接口默认渠道时可设置 Telegram 图片压缩，默认关闭。旧版已自定义的请求与响应仍可编辑。
- **通用 HTTP** 选择 POST 或 PUT、请求格式和响应类型。JSON 响应支持 `$[0].src`、`$.data.url` 等路径。展开 **高级请求与响应** 可填写附加参数、成功状态码、业务状态路径和相对链接前缀。二进制请求直接发送文件内容，纯文本响应直接读取链接。
- 只有一套图床时直接编辑，添加多套后通过 **编辑配置** 切换。点 **停用** 可暂停使用当前默认图床。切换图床不会迁移历史图片。
- 运行记录和图片地址缓存保存在笔记库插件目录的 `state.json` 及其备份中。更换设备时，首次更新已有文章可能需要重新核对同名文件。

## 直传到 Cloudflare R2 或 S3

在 **图床管理 → 新增图床** 中选择直传类型。若通过 CloudFlare-ImgBed 转发图片，继续在原模板中选择上传渠道即可。

| 配置项 | Cloudflare R2 | S3 兼容存储 |
| --- | --- | --- |
| 接口 | 32 位 Cloudflare 账户 ID，或完整的 [R2 S3 API 地址](https://developers.cloudflare.com/r2/api/tokens/)，不含桶名。指定管辖区的桶用对应的完整地址 | AWS 留空时根据区域自动生成。其他服务填写 HTTPS 接口，如 `https://storage.example.org:9000`，不含桶名和目录 |
| 区域和寻址 | 固定 `auto`，路径式 | 填桶所在区域或服务商指定的区域。默认 `bucket.host`，使用 `host/bucket` 时开启「路径式寻址」 |
| 公开访问地址 | 必填。使用[绑定到桶的自定义域名](https://developers.cloudflare.com/r2/buckets/public-buckets/)，如 `https://img.example.com`。开发测试可用 `r2.dev` | 填映射到桶根的 CDN 地址，支持路径前缀。桶本身可公开读取时可留空 |

1. 填写 **存储桶** 和 **上传目录**。目录默认为 `blog`，可留空或使用 `blog/{{year}}/{{month}}/{{slug}}`。公开地址对应桶根，上传目录只填一次。
2. 输入这套配置的 **Access Key ID** 和 **Secret Access Key**。如果密钥带有 **Session Token**，请展开 **使用临时凭据** 填写。点 **保存凭据**。三项一起存入 Obsidian 密钥存储，更换配置、接口、桶、区域或寻址方式后需要重新保存。
3. 点 **预览地址** 检查样例上传目标和公开链接，再按需 **测试上传**。测试时目录变量 `{{slug}}` 取 `test`。只有公开链接会写入笔记。

直传使用 [AWS Signature V4](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html) 和单次 [PutObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html)。服务需支持 `If-None-Match: *` 条件写入。图片按内容 SHA-256 和扩展名命名，同名对象不会被覆盖。插件会匿名下载公开图片并比对内容。链接不可读、内容不符或 CDN 自动转码时，发布暂停并保留本地文件。请让图片地址返回原图。

## 开发与本地安装

源码在 `src/`，测试在 `tests/`。在项目根目录使用 Node.js 22 或更高版本安装依赖并验证构建。

```sh
npm ci
npm test
```

测试会执行类型检查、打包、模拟发布流程和加载检查，不连接真实图床或 GitHub。单独打包可运行 `npm run build`，生成的 `main.js` 位于项目根目录。

使用以下命令更新本地笔记库。将参数换成包含 `.obsidian/` 的笔记库路径。

```sh
npm run install:local -- "/path/to/vault"
```

该命令先运行完整测试，再复制上面列出的四个文件。已有的 `data.json`、Token、发布记录和启用状态保持原样。在 Obsidian 中重新加载插件即可生效。

接口说明见 [CloudFlare-ImgBed 上传 API](https://cfbed.sanyue.de/api/upload.html)、[GitHub 仓库文件](https://docs.github.com/en/rest/repos/contents)、[GitHub PR](https://docs.github.com/en/rest/pulls/pulls) 和 [工作流运行记录](https://docs.github.com/en/rest/actions/workflow-runs)。
