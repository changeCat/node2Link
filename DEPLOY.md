# Cloudflare Workers 部署

本项目使用 Workers Builds 从 GitHub 的 `main` 分支发布。迁移时保留原 Pages 项目和域名，先用新 Worker 的 `workers.dev` 地址验证。

每次构建开始时自动取当前北京时间（`Asia/Shanghai`），生成精确到秒的版本号，例如 `20261024220000`。版本号写入本次 Worker 构建产物，并在构建日志与管理页面设置按钮附近显示；同一提交重新构建也会按新的构建时间生成，无需手动维护版本号或配置版本环境变量。页面刷新不会改变版本号，下一次构建发布成功后刷新页面即可看到新版本。

## 从现有 Pages 迁移

1. 在同一 Cloudflare 账户的 **Workers 和 Pages → 创建应用程序** 中新建 Worker，或选择已创建的目标 Worker。首次可直接发布代码，再配置绑定。仓库默认名称为 `node2link`，本地发布时请确认目标名称与 [wrangler.jsonc](wrangler.jsonc) 的 `name` 一致。
2. 打开**新 Worker → 绑定**，手动添加 D1 数据库绑定 `DB`、KV 命名空间绑定 `KV`，分别选择旧 Pages 生产绑定指向的同一资源，并保存部署。绑定名区分大小写。迁移已有数据无需执行 SQL。
3. 在**新 Worker → 设置 → 变量和机密**中，按旧 Pages 生产环境原样设置应用变量。加密值从原密码或密钥管理器重新填写。将密码、Token 和 `SESSION_SECRET` 保存为 Secret。
4. 在**设置 → 构建**连接 GitHub 仓库，生产分支选 `main`，根目录选仓库根目录。构建命令填 `npm run workers:build`，部署命令填 `npm run deploy`。后续发布保留控制台已有的 D1、KV、运行时变量和机密。应用读写数据前需要完成第 2、3 步。
5. 打开新 Worker 的 `/login`，核对原有节点、分享和订阅内容。可以把原订阅链接的域名替换为新域名进行验证，保留完整路径。两端访问同一份生产数据，在任一端保存配置都会影响另一端。需要沿用已有自定义域名时，验证成功后再安排域名切换。

全新空库才需要在 D1 控制台依次执行 [0001_storage.sql](migrations/0001_storage.sql) 和 [0002_request_scope_index.sql](migrations/0002_request_scope_index.sql)。运行时代码不会自动建表或升级 schema。

## 环境变量

已有环境变量名称和含义保持不变：

- `ADMIN_PASSWORD`、`ADMIN_USERNAME`
- `PASSWORD`、`USERNAME`
- `SESSION_SECRET`
- `TOKEN`、`SUBSCRIPTION_ID`
- `LINK`、`LINKSUB`
- `SUBNAME`、`SUBAPI`、`SUBUPTIME`
- `API_SUBSCRIPTION_ENABLED`
- `TGTOKEN`、`TGID`
- `WARP`

业务变量直接配置在 Worker 运行环境中。不要把密码、Token 或生产资源 ID 提交到仓库。

`LINK` 在尚未通过页面保存主订阅时作为初始只读正文；`LINKSUB` 会继续附加到主订阅来源。页面保存主订阅后，以保存内容为准。

## UDP 端口探测

线上 Worker 的 TCP 检查由 Worker 自己发起。要启用 UDP 检查，需要一台能够向节点发送 UDP 的主机。探测服务每次只向保存的地址和端口发送一个包，HY2 使用 QUIC 版本协商探测。Worker 仅向服务传递目标主机、端口和探测类型。

1. 在探测主机上准备 Node.js 22 或更高版本和本仓库代码，将随机密钥保存在该进程的环境变量 `UDP_PROBE_TOKEN` 中。
2. 在仓库目录执行 `node scripts/udp-probe-server.mjs` 并保持运行。服务默认监听 `127.0.0.1:8789`，可通过 `UDP_PROBE_PORT` 修改端口。
3. 使用 HTTPS 反向代理将自己的 `https://probe.example.com/probe` 转发到 `http://127.0.0.1:8789/probe`，保留请求头。
4. 在 Worker 的变量中将 `UDP_PROBE_URL` 设为上述完整 HTTPS 地址，将同一密钥保存为 Worker Secret `UDP_PROBE_TOKEN`。部署后，可登录并向 `POST /api/originals/test-port` 提交原始节点的 `id` 和当前列表的 `revision` 验证结果。

## 全新配置

当前代码按空 D1 和空 KV 工作，不读取或迁移历史 KV 格式。首次发布后：

1. 打开 `/login` 并登录。
2. 在主订阅页面保存内容。
3. 在设置页面保存需要覆盖环境变量默认值的设置。
4. 如果启用了 API 订阅，保存模板和 Token，再导入节点。
5. 创建需要的分享链接。

开始使用前应已手工建立两张 D1 表及索引。主订阅首次保存后，D1 中出现 `main.head`，KV 中出现 `blob.main.*`。

## 存储检查

D1 的 `node2link_records` 保存：

- `settings.*`
- `identity`
- `main.head`
- `shares.*`
- `revoked.*`
- `api.settings`
- `api.bootstrap`
- `requests.*`

D1 的 `node2link_nodes` 保存当前 API 节点。

KV 只保存：

- `blob.main.*`：主订阅当前正文和最近一次备份
- `blob.share.*`：JSON 编码后接近 D1 单行限制的极端分享正文

普通分享、设置、API 节点和请求日志不写 KV。

## 验证

本地执行：

```bash
npm ci
npm run workers:build
npm run test:e2e
```

发布后检查：

1. `/login` 返回登录页面。
2. 使用原登录凭据核对主订阅、分享链接和当前正文。在测试资源上验证写入。
3. 在测试资源上确认普通分享可以创建、修改、暂停、恢复、重置和删除。
4. `/dashboard` 和 `/requests` 正常加载。
5. D1 两张表及索引已由 migration 手工创建。
6. KV 中只出现 `blob.main.*`；只有极端大分享才出现 `blob.share.*`。

## 故障处理

### 返回 D1 或 KV 绑定不可用

在目标 Worker 的“绑定”中确认 `DB` 和 `KV` 的名称、类型和所选资源。保存部署绑定后，再重试 Git 发布。

### D1 读取或写入失败

确认绑定指向可用数据库，并在 D1 控制台检查两张表和索引是否存在。首次配置时完整运行 [0001_storage.sql](migrations/0001_storage.sql)；后续按版本顺序手工执行新增 migration。

### 页面为空

空数据库首次部署时属于正常状态。登录后重新添加数据即可。环境变量 `TOKEN`、`LINK` 等仍会作为初始配置生效。

### Workers 构建失败

在部署日志中定位 `check`、`test`、`build` 或 `smoke` 的失败步骤。本地使用 `npm run workers:build` 复现，再运行 `npm run deploy:check` 离线验证部署包。


### 自定义转换与默认回退

设置 → 转换配置中选择“自定义服务”，添加名称、类型和基础地址，再单选启用其中一条。添加、编辑和删除直接保存到列表；启用项及默认/自定义模式的选择，需要点击“保存”才生效。保存列表不会顺带保存待生效的选择。失败保留输入或待保存选择，当前生效项保持原值；删除当前生效项后使用默认，不自动启用其他自定义项。支持 Sublink Worker 与 Subconverter，可保存多条但只有一条生效；该项失败后只回退默认，不尝试其他未启用的自定义项。旧的单地址 Subconverter 配置会保留地址和访问密钥路径。

现有 VPS 可以继续使用 `tindy2013/subconverter`，不用更换镜像。已采用校验网关的部署可保留 8100 端口、域名与访问密钥，后端不要额外映射宿主机端口。项目填带密钥路径的基础地址，不附加 `/sub` 或查询参数。

官方原版 a0d4eab 的 [协议模型](https://github.com/tindy2013/subconverter/blob/a0d4eab/src/parser/config/proxy.h) 不包含 VLESS。向 Loon 转换时，项目会拒绝已知节点丢失的结果并回退默认。Sublink Worker 会实际尝试目标接口（包括 /loon、/quanx），不可用或返回无效内容才回退。后续服务沿用这些接口新增支持时可直接使用。Sublink 使用自身规则；Subconverter 与默认回退固定使用代码中的内置规则，不再允许设置自定义规则，旧规则配置和 SUBCONFIG 环境变量不再生效。

`/version` 成功只能证明服务能响应。请实际更新订阅，在通知中核对目标格式、实际转换服务、回退原因，以及 Loon 输入和输出节点数量，再检查节点连接。默认回退也会校验内容；全部转换失败或仍丢失已知节点时返回 502，避免成功更新为残缺节点。来源含远程结构化配置或输出 Remote Proxy 时，通知会说明数量未完全核验。

转换阶段共享 30 秒预算，自定义最多占用 8 秒，失败立即回退默认。普通节点的 Base64 输出本地生成，无需外部转换。通知只显示服务类型与域名，不包含访问密钥路径；但回退到默认服务时，默认后端会收到订阅来源及节点信息，管理页面会明确提示。
