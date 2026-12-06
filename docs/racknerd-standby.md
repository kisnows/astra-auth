# RackNerd AstraAuth 温备与故障切换

本文定义 RackNerd 备用节点的边界、同步协议和故障切换顺序。RackNerd 是单写主节点 `dmit` 的温备恢复目标。它不能与 `dmit` 同时提供可写的生产 Auth 服务。

## 节点边界

- `dmit` 是唯一生产写入端，继续使用 `https://auth.yuanqi.app`。
- RackNerd 使用独立的 `/opt/astra-auth-standby` 目录保存镜像、备份和恢复材料。
- RackNerd 不绑定 `auth.yuanqi.app`，不加入生产 DNS，不接收生产 OAuth 回调，不启动可写 SQLite 容器。
- RackNerd 的 SSH 连接必须使用专用、固定的 `known_hosts` 文件和 `StrictHostKeyChecking=yes`。
- 发布编排使用 RackNerd 上的受限 `astra-auth-stage` 账号。该账号只负责接收 staging 文件，并通过固定的 root-owned wrapper 和最小 sudoers 规则执行 staging。不要给 dmit 配置持久的 root SSH key。
- 备用节点复用生产数据库、OIDC signing key、`AUTH_SECRET`、`INTERNAL_AUTH_SECRET`、issuer、用户 ID、client ID 和回调契约。它们来自受限备份，不写入仓库。

## 每次发布

发布人员完成 CI artifact 校验和 `dmit` 部署后，必须继续完成以下步骤，才算发布闭环。

1. 在 `dmit` 执行生产备份并确认 SQLite integrity check。
2. 使用 `scripts/racknerd-standby-sync.sh` 将该备份通过固定 host key、独立私钥和 `internal-sftp` chroot 复制到 RackNerd。脚本先写入 `.partial` 文件，再通过 SFTP 回读并在 dmit 计算 SHA-256。只有校验通过才顺序原子改名发布归档和清单，失败时只清理本次临时文件，保留所有完整快照。同步账号没有远端 shell，也不能读取生产 secrets。
3. 通过 RackNerd 上的固定 staging wrapper 执行 `scripts/racknerd-standby-stage.sh`，加载同一份 Linux amd64 镜像，先核对 CI 镜像归档 SHA-256，再核对 OCI source、revision 和架构，并将备份复制到 root-only 的 `verified-snapshots` 目录。wrapper 只允许 `astra-auth-stage` 通过 sudo 调用，脚本不会启动容器，也不会直接向受限 SFTP 可写目录写入校验文件。
4. 在私有运维路径执行 SQLite integrity、备份清单和镜像 revision 检查。公网入口、生产 issuer 和 DNS 不应因温备发布而改变。
5. 记录两台主机的 commit、镜像 ID、备份 SHA-256、同步时间和最近一次 staging 验收结果。

两个脚本都要求调用者显式提供路径和主机参数，避免把本机默认目录或未经核实的 SSH 主机当成生产目标。`deploy-and-stage.sh` 的 `RACKNERD_STAGE_COMMAND` 必须是 RackNerd 上固定的绝对 wrapper 路径。

### staging SSH 账号

RackNerd 上的 staging 账号应按以下边界配置，具体用户、密钥和路径只存放在主机上，不进入仓库。

```text
User: astra-auth-stage
RACKNERD_STAGE_TARGET=astra-auth-stage@<racknerd-host>
RACKNERD_STAGE_COMMAND=/usr/local/sbin/astra-auth-racknerd-stage
RACKNERD_STAGE_DIR=/opt/astra-auth-standby/incoming
```

`/usr/local/sbin/astra-auth-racknerd-stage` 必须由 root 拥有且不可由 staging 用户修改。它接收固定的五个位置参数，依次为镜像归档、发布 revision、CI 镜像归档 SHA-256、Auth 备份归档和 standby 根目录，校验参数后调用 `/opt/astra-auth-standby/tools/racknerd-standby-stage.sh`。root 侧脚本在 `docker load` 前重新计算镜像归档 SHA-256，因此 staging 用户不能只伪造 OCI label 绕过镜像替换检查。sudoers 只允许 `astra-auth-stage` 无密码执行这一个 wrapper，禁止通用 root shell、端口转发、PTY、Agent forwarding 和 X11 forwarding。`incoming` 目录可由 staging 用户写入，`verified-snapshots`、`releases` 和 staging 工具保持 root-only。

安装或更新 wrapper 时，在 RackNerd 上以 root 执行，并从已审查的发布 checkout 复制文件。安装后立即固定属主和权限。

```bash
install -o root -g root -m 0755 scripts/astra-auth-racknerd-stage-wrapper.sh \
  /usr/local/sbin/astra-auth-racknerd-stage
install -o root -g root -m 0755 scripts/racknerd-standby-stage.sh \
  /opt/astra-auth-standby/tools/racknerd-standby-stage.sh
install -d -o astra-auth-stage -g astra-auth-stage -m 0700 \
  /opt/astra-auth-standby/incoming
install -d -o root -g root -m 0700 \
  /opt/astra-auth-standby/verified-snapshots /opt/astra-auth-standby/releases
```

将以下内容保存为 `/etc/sudoers.d/astra-auth-stage`，然后用 `visudo -cf` 校验。sudoers 只放行这个固定 wrapper，wrapper 自身还会校验五个参数和固定目录，因此 SSH 用户不能借此获得通用 root shell。

```text
Defaults:astra-auth-stage !requiretty
astra-auth-stage ALL=(root) NOPASSWD: /usr/local/sbin/astra-auth-racknerd-stage
```

验证安装结果时应检查 `stat`、`namei -l`、`visudo -cf /etc/sudoers` 和一次带伪造路径的拒绝测试。还应使用 `sshd -t` 并 reload sshd，确认 staging 用户的 `authorized_keys` 使用 `restrict`，禁用 agent、X11、TCP forwarding 和 PTY。发布机的 smoke test 只执行 `sudo -- /usr/local/sbin/astra-auth-racknerd-stage ...`，不得通过 SSH 传递 shell 片段。

## 同步配置

`dmit` 上的定时任务应调用 `racknerd-standby-sync.sh`。建议使用专用服务账号、仅可写入 `/opt/astra-auth-standby/snapshots` 的 SSH key 和专用 known_hosts。服务账号不应拥有 RackNerd 的 root 登录权限，除非主机的部署方案确实需要 root，并已将 key 限制为单一同步命令。

示例环境变量如下，真实值只放在 `dmit` 的 root-only 配置文件或密钥存储中。

```text
AUTH_BACKUP_SOURCE=/var/backups/astra-auth/astra-auth-<timestamp>.tgz
RACKNERD_SSH_TARGET=astra-auth-sync@<racknerd-host>
RACKNERD_SSH_PORT=<ssh-port>
RACKNERD_KNOWN_HOSTS=/etc/astra-auth/racknerd-known_hosts
RACKNERD_HOST_KEY_ALIAS='[23.95.248.132]:46065'
RACKNERD_SSH_IDENTITY=/etc/astra-auth/racknerd_sync_ed25519
RACKNERD_SFTP_DIR=/snapshots
```

任务应先生成新的 `.tgz`，再执行同步。RackNerd 的 `astra-auth-sync` 用户使用 `ChrootDirectory /opt/astra-auth-standby` 和 `ForceCommand internal-sftp -d /snapshots -u 077`，所以脚本中的 `/snapshots` 是 chroot 内路径。同步脚本还会在每次上传和最终改名后显式执行 `chmod 600`，不能依赖 sshd 的默认 umask。同步成功后写入最后成功时间、源归档时间、归档文件名和 SHA-256。同步失败不能删除或覆盖上一次成功快照。RPO 由定时周期决定，切换时必须在收据中记录实际最后同步时间。

定时器应在 `dmit` 上运行，不能在 RackNerd 上反向拉取生产数据库。RackNerd 只接收由 `dmit` 推送的完整归档，避免备用节点成为第二个 SQLite writer。

推荐在 `dmit` 使用仓库中的 `scripts/backup-and-sync-racknerd.sh` root-only wrapper。wrapper 先调用现有 `/opt/astra-auth/tools/backup.sh`，从该次备份的明确输出中取得归档路径，再设置 `AUTH_BACKUP_SOURCE` 调用同步脚本。不要用“目录中最新文件”猜测备份，也不要把密码或密钥写进 unit。

定时器模板如下。`ExecStart` 指向 wrapper，具体的备份输出解析和失败告警由部署环境实现。

```ini
# /etc/systemd/system/astra-auth-racknerd-sync.service
[Unit]
Description=Push the verified AstraAuth backup to RackNerd standby
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
EnvironmentFile=/etc/astra-auth/racknerd-sync.env
ExecStart=/opt/astra-auth/tools/backup-and-sync-racknerd.sh
```

```ini
# /etc/systemd/system/astra-auth-racknerd-sync.timer
[Unit]
Description=Periodic AstraAuth backup replication to RackNerd

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
Unit=astra-auth-racknerd-sync.service

[Install]
WantedBy=timers.target
```

安装后运行 `systemctl daemon-reload`、`systemctl enable --now astra-auth-racknerd-sync.timer`，并手动执行一次 service 验证归档 SHA-256 和 RackNerd 快照。定时任务失败时必须告警，不得删除上一份成功快照。

## 真实测试

备用实例首次部署时应只使用 RackNerd 私有地址或临时高位端口。测试顺序如下：

1. 核对 SSH host key、hostname、操作系统、Docker 架构、磁盘和内存。
2. 将固定镜像加载到 RackNerd，执行 `racknerd-standby-stage.sh`。
3. 从最新归档恢复到临时 staging 目录，运行 `PRAGMA integrity_check`。
4. 使用独立测试 Compose 在回环地址或 Tailnet 地址启动只读验收实例。不要使用 `auth.yuanqi.app` 的公网回调。
5. 通过 RackNerd IP 或 Tailnet IP 检查 `/api/health`、`/.well-known/openid-configuration` 和管理页面响应。
6. 验收后停止并删除临时容器，保留镜像、归档、校验文件和收据。

IP 直连只能证明应用和本地反向代理可达。OIDC 登录验收仍需使用保持原 issuer 的前门或受控 hosts/SNI 测试，不能把 IP 地址写入生产 OAuth redirect URI。

## dmit 故障切换

### 切换前

1. 确认故障来自 `dmit` Auth 服务或其网络入口，而不是单个客户端或边缘缓存。
2. 隔离 `dmit` 的 Auth 容器和备份 writer，确保它不会在 RackNerd 启动后继续写 SQLite。
3. 找到 RackNerd 上最后一个完整归档，核对 `.sha256`，记录归档时间和 RPO。

### 启动 RackNerd

1. 在 RackNerd 恢复最后归档中的 `auth.sqlite`、环境配置和 OIDC signing key。
2. 运行 SQLite integrity check，检查镜像的 OCI revision/source 和 deployment 清单。
3. 启动唯一的可写 Auth 实例，但暂时只绑定 RackNerd 私有地址。
4. 通过私有地址检查 `/api/health`、OIDC discovery、管理登录和至少一个接入应用的 callback。
5. 将既有前门回源切换到 RackNerd。前门可以是 Cloudflare、现有 Nginx 或其他已验证的 HTTPS 入口。切换时保持 `https://auth.yuanqi.app` issuer、证书、client ID、用户 ID 和 redirect URI 不变。
6. 公开验证 discovery、health、管理登录和一个业务应用，再宣布切换完成。

不要直接把 `auth.yuanqi.app` DNS 指向 RackNerd 公网 IP，除非已在 RackNerd 配置有效证书、443 SNI、回滚 DNS 和公网 HTTPS 验收。IP 直连是备用实例健康检查，不是最终切换方式。

### 回切到 dmit

1. 停止 RackNerd 的 Auth 写入。
2. 生成并校验 RackNerd 最新归档。
3. 将该归档和运行配置恢复到 `dmit`，执行 SQLite integrity check。
4. 启动 `dmit` 唯一可写实例，先通过私有入口完成 discovery、管理登录和业务 callback 验收。
5. 将前门切回 `dmit`，确认 RackNerd 已停止写入。
6. 保存切换时间、RPO、RTO、最后同步 SHA-256 和回滚点。

## 回滚边界

- 同步失败时只删除远端当前传输中的 `.partial` 文件，不触碰旧快照。
- 镜像 staging 失败时不启动容器，不改变公网入口。
- 生产切换失败时先停止 RackNerd 写入，再恢复前门和 `dmit` 的唯一写入状态。
- 不删除旧镜像、生产备份、OIDC signing key、数据库归档或 DNS 回滚材料。
