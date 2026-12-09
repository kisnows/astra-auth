# AstraAuth 发布与生产部署手册

本文定义 AstraAuth 从代码变更到生产切换的标准流程。生产环境使用固定 commit 和固定镜像标签，不直接跟随 `main`，也不在生产主机重新编译。

## 发布边界

- 源码仓库为 `https://github.com/kisnows/astra-auth`。
- 生产 issuer 为 `https://auth.yuanqi.app`。
- 生产主机为 `dmit`，部署目录为 `/opt/astra-auth`。
- 生产 Compose 为 `/opt/astra-auth/compose.yml`。
- 生产数据目录为 `/var/lib/astra-auth`，SQLite 数据库为 `/var/lib/astra-auth/data/auth.sqlite`。
- 发布只切换应用镜像。用户、客户端、授权、OIDC 签名密钥、issuer、回调地址和数据库必须保留。

## 版本进入 main

1. 在功能分支完成代码和测试。
2. 创建 Pull Request，并检查认证契约、数据迁移、OIDC 回调、管理员界面和回滚影响。
3. 等待 `Validate Auth` 工作流通过。
4. 合并到 `main`。
5. 记录合并后的完整 commit SHA，后续所有构建、artifact 和生产部署都使用这个 SHA。

不要用本地未提交工作树、浮动分支、`latest` 镜像或生产主机临时编译结果作为发布版本。

## CI 校验和构建

GitHub Actions 文件为 `.github/workflows/ci.yml`。工作流在 Pull Request、`main` 推送和手动触发时运行。

CI 固定使用以下工具链：

```text
Node.js 22.22.1
pnpm 9.12.0
Docker linux/amd64
```

CI 执行顺序如下：

1. Checkout PR 或目标 commit。
2. 安装 pnpm 和 Node.js。
3. 执行 `pnpm install --frozen-lockfile`。
4. 执行 `pnpm check`。
5. 构建 Linux amd64 Docker 镜像。
6. 写入 `org.opencontainers.image.source` 和 `org.opencontainers.image.revision` 标签。
7. 导出 gzip 镜像归档。
8. 生成 revision 文件、镜像元数据和 `SHA256SUMS`。
9. 上传带有 commit 的 artifact。

`pnpm check` 包含 lint、Vitest、数据库迁移测试和 Next.js 生产构建。生产构建使用 `next build --webpack`。

CI artifact 至少包含：

```text
astra-auth-<commit>.tar.gz
revision.txt
image-metadata.json
SHA256SUMS
```

发布人员必须同时核对以下值：

- artifact 名称中的 commit
- `revision.txt`
- `image-metadata.json` 中的 source、revision、系统和架构
- `SHA256SUMS`
- GitHub `main` 当前 commit

## 生产发布前准备

生产发布前在 `dmit` 执行 `/opt/astra-auth/tools/backup.sh`。备份必须包含数据库、OIDC signing key、客户端配置、Compose、环境配置、部署记录、源码归档和当前镜像引用。

备份完成后需要保存：

- 备份归档路径和 SHA-256
- SQLite integrity check 结果
- 当前镜像标签和 image ID
- 当前 Compose 文件
- 当前 deployment 记录
- 当前源码归档

备份失败、SQLite 检查失败、目标主机或镜像架构不匹配时停止发布。

## 生产切换

1. 将已校验的镜像归档传到 `dmit` 临时目录。
2. 在 `dmit` 执行 `docker load`。
3. 检查加载后的 OCI source、revision、系统、架构和 image ID。
4. 保存部署前的 Compose、deployment 记录和源码归档。
5. 只更新 `/opt/astra-auth/compose.yml` 中的镜像引用。
6. 执行 `docker compose up -d --no-build`。
7. 等待容器 healthcheck 恢复为 `healthy`。

不得替换 `/var/lib/astra-auth`，不得删除数据卷，不得生成新的空数据库，不得重置 OAuth client secret，不得改变 issuer 或公开回调地址。

## 部署后校验

先执行：

```text
python3 /opt/astra-auth/tools/verify-deployment.py
```

该脚本必须确认 GitHub `main`、生产源码、运行镜像、源码归档、部署记录和容器健康状态一致，并确认容器内没有运行时源码修改。

随后执行公开端点校验：

```text
GET https://auth.yuanqi.app/.well-known/openid-configuration -> 200
GET https://auth.yuanqi.app/api/health -> 200
```

管理后台和业务验收至少覆盖：

- `/admin/clients` 可以加载。
- 全账号、指定账号和停用客户端的显示语义正确。
- `openid profile email` scope 保持不变。
- 一个允许所有有效账号的应用完成授权、回调和业务会话。
- 一个指定账号应用对非指定账号返回拒绝。
- 一个管理员专用应用完成管理员登录。
- Ops 未认证 session 返回 `401`，已认证 session 返回 `200`。
- 应用能读取 `iss`、`sub`、`email` 和 `email_verified`。

容器 healthcheck 只证明 Auth 进程健康，不能替代接入应用的真实登录验收。

## 回滚

生产发布必须保留上一版本镜像和部署前文件。发生 healthcheck、OIDC discovery、管理员后台或关键接入方回归失败时：

1. 恢复部署前 Compose 文件。
2. 恢复部署前 deployment 记录。
3. 将镜像切回上一版本固定标签。
4. 执行 `docker compose up -d`。
5. 等待旧版本恢复 healthy。
6. 重新运行 `verify-deployment.py`。
7. 重新检查 discovery、health 和关键登录路径。

代码镜像回滚默认不回写数据库。客户端访问范围、用户停用、迁移和授权变更必须依据各自的 before/after 回执和数据库备份单独回滚。

## RackNerd 备用节点

详细的同步协议、真实测试和故障切换步骤见 [RackNerd AstraAuth 温备与故障切换](racknerd-standby.md)。每次发布都必须完成 dmit 部署、RackNerd 镜像 staging 和最新 Auth 归档同步，才能关闭发布记录。

标准发布编排使用 `scripts/deploy-and-stage.sh`。它要求发布者显式提供已经通过 CI 校验的镜像归档、commit、镜像 SHA-256 和 RackNerd staging SSH 参数，按以下顺序执行：

1. 在 dmit 加载并校验镜像的 OCI source、revision、系统和架构。
2. 调用现有生产备份脚本，保存当前部署的回滚材料。
3. 切换 dmit 的固定 Compose 镜像并等待容器恢复 `healthy`。
4. 运行 `verify-deployment.py`，确认源码、镜像、部署记录和容器状态一致。
5. 调用 `backup-and-sync-racknerd.sh`，把本次发布对应的最新数据库和身份材料通过受限 SFTP 推送到 RackNerd。
6. 通过显式的受限 staging SSH 连接把同一镜像和同一备份交给 RackNerd 的固定 wrapper，再由 wrapper 调用 `racknerd-standby-stage.sh`。该脚本只登记已验证的镜像和恢复快照，不启动公网服务。发布机不得持有持久的 RackNerd root SSH key。

RackNerd 的 staging 工具需要 Python 3，并在 /tmp 中暂存一份仅 staging 执行身份可读写的镜像副本；预留一份镜像归档大小的额外空间。若编排报告 `dmit=healthy racknerd=failed`，生产已经验收，不回滚，也不要重跑完整编排。保留 `compose.yml.before-<revision>`，先核对 dmit 当前版本及健康状态，再按 [温备手册](racknerd-standby.md) 单独补齐归档同步和镜像 staging。只有当前 Compose 与原回滚副本逐字节一致时，才允许原版本完整重试；副本不同或无法确认时先人工核对，不要删除旧副本来绕过检查。若 dmit 在切换后未通过验收，检查回滚输出并复核旧版本健康。

编排脚本不会自动修改 DNS、HTTPS 前门或生产 OAuth 回调。dmit 发布已经成功但 RackNerd staging 失败时，脚本会以失败退出，发布记录必须保持未关闭，后续应先完成 staging 或按生产回滚步骤恢复 dmit。

RackNerd 采用冷备用或热 standby 模式，不能与 `dmit` 形成双主写入。备用节点不直接绑定 `auth.yuanqi.app` 主入口，也不接收生产写请求。

备用部署必须具备：

- 与生产相同的固定镜像和 OCI revision。
- 独立的备用 Compose 和数据目录。
- 最新 Auth SQLite、OIDC signing key、客户端配置和环境配置的受限同步。
- 只读或隔离的健康端点。
- DNS、HTTPS 证书、反向代理和入口切换方案。
- 可执行的从 `dmit` 停写、同步最后数据、切换入口、启动备用节点和回归 OIDC 的步骤。

切换前必须先停止 `dmit` 的 Auth 写入，完成最后一次数据库和配置同步，再启动 RackNerd。恢复时保留原 issuer、用户 ID、client ID、signing key 和回调契约。切换完成后需要运行部署校验、OIDC discovery、管理员登录和至少一个接入应用的真实回调验收。

RackNerd 备用节点的主机、磁盘、HTTPS、DNS 和实时同步能力在单独的灾备变更中核实。完成核实前，不能把备用节点标记为已接管生产。任何发布脚本或定时任务都必须保留 `.partial` 传输文件的校验与原子改名行为，并保留上一份完整快照。

## 历史已验证发布

2026-12-04 的生产部署已验证：

- commit `1b75839bdabc0a90d300211e9c41930d8faa68ba`
- 运行镜像 `astra-auth:1b75839bdabc0a90d300211e9c41930d8faa68ba-prod`
- 容器状态 `running healthy`
- OIDC discovery `200`
- health `200`
- 管理后台客户端清单加载成功
- `/icon.svg` 返回 `200`，管理后台页面已引用 favicon
- 部署前备份和旧镜像回滚路径已保留

详细生产回执位于 `unified-ops/inventory/astra-auth-production-deployment-20261204.json`。

## 当前已验证发布

2026-12-06 的生产部署已验证：

- commit `5c7ce4604519a3b24f5e6af0641943f94467e4fe`
- 运行镜像 `astra-auth:5c7ce4604519a3b24f5e6af0641943f94467e4fe-prod`
- 容器状态 `running healthy`
- OIDC discovery `200`
- health `200`
- 管理后台 `200`
- `/icon.svg` `200`
- RackNerd 已登记相同 revision 和最新生产备份
- RackNerd staging 容器保持停止状态，没有绑定生产 issuer
- 生产备份和旧镜像回滚路径已保留

详细生产回执位于 `unified-ops/inventory/astra-auth-production-deployment-20261206.json`。
RackNerd 温备回执位于 `unified-ops/inventory/astra-auth-release-and-racknerd-20261206-final.json`。
